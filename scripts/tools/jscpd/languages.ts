/**
 * The languages the duplication ratchet reads, and the jscpd scans that read
 * them.
 *
 * TypeScript keeps jscpd's own config file, `.jscpd.json`. The other languages
 * are in `.jscpd-languages.json`, grouped into scans: walking the tree is most
 * of a scan's cost, so languages that ignore the same import statements share
 * one. Languages with semicolon-ended imports are kept apart from the rest: a
 * pattern that runs to the next `;` swallows most of a Go or Swift file, which
 * has none. Astro is alone because its files hold blocks of other languages.
 */

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { type Clone, parseReport } from "./ratchet.ts";

export const REPO_ROOT = path.join(import.meta.dirname, "..", "..", "..");
const LANGUAGES_FILE = ".jscpd-languages.json";

const LanguageSchema = z.strictObject({
  /** jscpd's names for the language's token formats. */
  formats: z.array(z.string()).min(1),
  /** The only extensions read; turbo.json and lefthook.yml cover the same ones. */
  extensions: z.array(z.string()).min(1),
});
export type Language = z.infer<typeof LanguageSchema>;

const LanguagesFileSchema = z.strictObject({
  paths: z.array(z.string()).min(1),
  minTokens: z.number().int().positive(),
  ignore: z.array(z.string()),
  scans: z.array(
    z.strictObject({
      /** Import and package statements, which are not duplicated code. */
      ignorePattern: z.array(z.string()),
      skipComments: z.boolean().default(false),
      languages: z.record(z.string(), LanguageSchema),
    }),
  ),
});

type Scan = {
  languages: Record<string, Language>;
  /** Command-line paths; none when the config names them. */
  paths: string[];
  /** A jscpd config: a repository file, or settings to write to one. */
  config: string | Record<string, unknown>;
};

export async function readLanguagesFile(): Promise<
  z.infer<typeof LanguagesFileSchema>
> {
  const text = await readFile(path.join(REPO_ROOT, LANGUAGES_FILE), "utf8");
  return LanguagesFileSchema.parse(JSON.parse(text));
}

export function baselineFile(language: string): string {
  return language === "typescript"
    ? ".jscpd-baseline.json"
    : `.jscpd-baseline.${language}.json`;
}

export async function loadScans(): Promise<Scan[]> {
  const file = await readLanguagesFile();
  return [
    {
      languages: {
        typescript: {
          formats: ["typescript", "tsx"],
          extensions: ["ts", "tsx"],
        },
      },
      paths: [],
      config: ".jscpd.json",
    },
    ...file.scans.map((scan) => {
      const languages = Object.values(scan.languages);
      const extensions = languages.flatMap((language) => language.extensions);
      return {
        languages: scan.languages,
        paths: file.paths,
        config: {
          pattern: `**/*.{${extensions.join(",")}}`,
          format: languages.flatMap((language) => language.formats),
          ignore: file.ignore,
          ignorePattern: scan.ignorePattern,
          mode: scan.skipComments ? "weak" : "mild",
          minTokens: file.minTokens,
          gitignore: true,
        },
      };
    }),
  ];
}

const SourcesSchema = z.object({
  statistics: z.object({
    formats: z.record(
      z.string(),
      z.object({ sources: z.number().int().nonnegative() }),
    ),
  }),
});

/** Split one report by language, refusing a language no file was read for. */
export function clonesByLanguage(
  report: unknown,
  languages: Record<string, Language>,
  root: string,
): Map<string, Clone[]> {
  const { formats } = SourcesSchema.parse(report).statistics;
  const result = new Map<string, Clone[]>();
  const owner = new Map<string, Clone[]>();
  for (const [name, language] of Object.entries(languages)) {
    if (
      !language.formats.some((format) => (formats[format]?.sources ?? 0) > 0)
    ) {
      throw new Error(
        `jscpd read no ${name} files, so its baseline proves nothing: fix the language's paths, extensions or ignores, or remove it if the language is gone`,
      );
    }
    const clones: Clone[] = [];
    result.set(name, clones);
    for (const extension of language.extensions) owner.set(extension, clones);
  }
  for (const clone of parseReport(report, root)) {
    const clones = owner.get(path.extname(clone.firstFile).slice(1));
    if (clones === undefined) {
      throw new Error(`no scanned language owns ${clone.firstFile}`);
    }
    clones.push(clone);
  }
  return result;
}

function jscpdBinary(): string {
  const binary = Bun.which("jscpd", {
    PATH: path.join(REPO_ROOT, "node_modules", ".bin"),
  });
  if (binary === null) {
    throw new Error("jscpd is not installed; run `bun install` at the root");
  }
  return binary;
}

/** Every clone jscpd finds under `root`, by language. */
export async function runScan(
  scan: Scan,
  root: string = REPO_ROOT,
): Promise<Map<string, Clone[]>> {
  const scratch = await mkdtemp(path.join(tmpdir(), "jscpd-"));
  try {
    let config = scan.config;
    if (typeof config !== "string") {
      const file = path.join(scratch, "config.json");
      await Bun.write(file, JSON.stringify(config));
      config = file;
    }
    const result =
      await Bun.$`${jscpdBinary()} --config ${config} --reporters json --absolute --output ${scratch} ${scan.paths}`
        .cwd(root)
        .quiet()
        .nothrow();
    if (result.exitCode !== 0) {
      throw new Error(
        `jscpd failed on ${Object.keys(scan.languages).join(", ")} (exit ${String(result.exitCode)}):\n${result.stderr.toString()}`,
      );
    }
    const report: unknown = JSON.parse(
      await readFile(path.join(scratch, "jscpd-report.json"), "utf8"),
    );
    return clonesByLanguage(report, scan.languages, root);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
