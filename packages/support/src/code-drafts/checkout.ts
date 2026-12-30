import type { Product } from "@shepherdjerred/ops-model/support/contract.ts";

const productPaths = {
  scout: "packages/scout-for-lol",
  media: "packages/media",
  streambot: "packages/streambot",
  tsmc: "packages/the-storm",
  bsk: "packages/better-skill-capped",
} satisfies Record<Product, string>;

const ignoredWords = new Set([
  "about",
  "allow",
  "could",
  "does",
  "feature",
  "have",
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

type CodeMatch = { path: string; line: number };
type CodeExcerpt = CodeMatch & { excerpt: string };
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
  const terms = new Set(question.toLowerCase().match(/[a-z\d]{4,}/gu));
  return [...terms]
    .filter((term) => !ignoredWords.has(term))
    .sort((left, right) => right.length - left.length)
    .slice(0, 4);
}

async function grepCheckout(
  checkout: string,
  revision: string,
  root: string,
  terms: string[],
): Promise<CodeMatch[]> {
  const { stdout, code } = await git(checkout, [
    "grep",
    "-n",
    "-I",
    "-F",
    "-i",
    "-m",
    "1",
    "--all-match",
    ...terms.flatMap((term) => ["-e", term]),
    revision,
    "--",
    ...["ts", "tsx", "java", "rs", "md", "mdx", "astro"].map(
      (extension) => `:(glob)${root}/**/*.${extension}`,
    ),
    ":(exclude,glob)**/*.test.*",
    ":(exclude,glob)**/*test-fixture*",
    ":(exclude,glob)**/test/**",
    ":(exclude,glob)**/tests/**",
    ":(exclude,glob)**/testing/**",
    ":(exclude,glob)**/fixtures/**",
    ":(exclude,glob)**/generated/**",
  ]);
  if (code !== 0 && code !== 1) throw new Error("Code checkout search failed");
  return stdout
    .split("\n")
    .flatMap((entry) => {
      const match = /^[a-f0-9]+:([^:]+):(\d+):/u.exec(entry);
      return match?.[1] === undefined || match[2] === undefined
        ? []
        : [{ path: match[1], line: Number(match[2]) }];
    })
    .slice(0, 8);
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
  let matches: CodeMatch[] = [];
  for (let count = terms.length; count > 0 && matches.length === 0; count--) {
    matches = await grepCheckout(
      checkout,
      revision,
      productPaths[product],
      terms.slice(0, count),
    );
  }
  const excerpts = await Promise.all(
    matches.map(async ({ path, line }) => {
      const source = await git(checkout, ["show", `${revision}:${path}`]);
      if (source.code !== 0)
        throw new Error("Support code source could not be read");
      const excerpt = source.stdout
        .split("\n")
        .slice(Math.max(0, line - 8), line + 12)
        .join("\n");
      return { path, line, excerpt: excerpt.slice(0, 2400) };
    }),
  );
  return { revision, excerpts };
}
