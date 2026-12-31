import type { Product } from "@shepherdjerred/ops-model/support/contract.ts";
import { productSourceSpec } from "./source-scope.ts";

const ignoredWords = new Set([
  "about",
  "allow",
  "could",
  "does",
  "feature",
  "have",
  "include",
  "member",
  "please",
  "scout",
  "should",
  "support",
  "that",
  "their",
  "them",
  "this",
  "what",
  "when",
  "where",
  "which",
  "with",
  "would",
]);

type CodeLocation = { path: string; line: number };
type CodeMatch = CodeLocation & { term: string };
type CodeExcerpt = CodeLocation & { excerpt: string };
type CodeEvidence = { revision: string; excerpts: CodeExcerpt[] };

async function git(checkout: string, args: string[]) {
  const command = Bun.spawn(["git", "--no-pager", "-C", checkout, ...args], {
    stdout: "pipe",
    stderr: "ignore",
    windowsHide: true,
    timeout: 3000,
    maxBuffer: 2 * 1024 * 1024,
    env: {
      PATH: Bun.env["PATH"],
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_NO_LAZY_FETCH: "1",
      GIT_OPTIONAL_LOCKS: "0",
      GIT_TERMINAL_PROMPT: "0",
    },
  });
  const [stdout, code] = await Promise.all([
    new Response(command.stdout).text(),
    command.exited,
  ]);
  return { stdout, code };
}

function searchTerms(question: string): string[] {
  const words = question.toLowerCase().match(/[a-z\d]{4,}/gu) ?? [];
  const terms = words
    .filter((term) => !ignoredWords.has(term))
    .map((term) => (term.length > 5 ? term.replace(/s$/u, "") : term));
  return [...new Set(terms)]
    .sort((left, right) => right.length - left.length)
    .slice(0, 4);
}

function rankMatches(matches: CodeMatch[], terms: string[]): CodeMatch[] {
  const files = Map.groupBy(matches, ({ path }) => path);
  const byTerm = Map.groupBy(matches, ({ term }) => term);
  const weights = new Map(
    terms.map((term) => {
      const paths = new Set(byTerm.get(term)?.map(({ path }) => path));
      return [term, Math.log2(1 + files.size / Math.max(paths.size, 1))];
    }),
  );
  return [...files.values()]
    .map((fileMatches) => {
      const path = fileMatches[0]?.path ?? "";
      const relativePath = path.split("/").slice(2).join("/").toLowerCase();
      const pathScore = terms
        .filter((term) => relativePath.includes(term))
        .reduce((score, term) => score + (weights.get(term) ?? 0), 0);
      return fileMatches
        .map((match) => {
          const nearbyTerms = new Set(
            fileMatches
              .filter(({ line }) => Math.abs(line - match.line) <= 6)
              .map(({ term }) => term),
          );
          const contentScore = [...nearbyTerms].reduce(
            (score, term) => score + (weights.get(term) ?? 0),
            0,
          );
          return { match, score: contentScore * 2 + pathScore * 3 };
        })
        .toSorted((left, right) => right.score - left.score)[0];
    })
    .filter((entry) => entry !== undefined)
    .sort((left, right) => right.score - left.score)
    .slice(0, 8)
    .map(({ match }) => match);
}

async function grepCheckout(
  checkout: string,
  revision: string,
  product: Product,
  terms: string[],
): Promise<CodeMatch[]> {
  const { stdout, code } = await git(checkout, [
    "grep",
    "-n",
    "-I",
    "-F",
    "-i",
    "-m",
    "8",
    "--only-matching",
    ...terms.flatMap((term) => ["-e", term]),
    revision,
    "--",
    ...productSourceSpec(product),
  ]);
  if (code !== 0 && code !== 1) throw new Error("Code checkout search failed");
  const matches = stdout.split("\n").flatMap((entry) => {
    const match = /^[a-f0-9]+:([^:]+):(\d+):([a-z\d]+)$/iu.exec(entry);
    return match?.[1] === undefined ||
      match[2] === undefined ||
      match[3] === undefined
      ? []
      : [
          {
            path: match[1],
            line: Number(match[2]),
            term: match[3].toLowerCase(),
          },
        ];
  });
  return rankMatches(matches, terms);
}

export async function readCodeEvidence(
  checkout: string,
  product: Product,
  question: string,
): Promise<CodeEvidence> {
  const head = await git(checkout, ["rev-parse", "--verify", "HEAD^{commit}"]);
  const revision = head.stdout.trim();
  if (head.code !== 0 || !/^[a-f0-9]{40}$/u.test(revision)) {
    throw new Error("Support code checkout has no readable revision");
  }
  const terms = searchTerms(question);
  const matches =
    terms.length === 0
      ? []
      : await grepCheckout(checkout, revision, product, terms);
  const excerpts = await Promise.all(
    matches.map(async ({ path, line }) => {
      const source = await git(checkout, ["show", `${revision}:${path}`]);
      if (source.code !== 0)
        throw new Error("Support code source could not be read");
      const excerpt = source.stdout
        .split("\n")
        .slice(Math.max(0, line - 8), line + 40)
        .join("\n");
      return { path, line, excerpt: excerpt.slice(0, 2400) };
    }),
  );
  return { revision, excerpts };
}
