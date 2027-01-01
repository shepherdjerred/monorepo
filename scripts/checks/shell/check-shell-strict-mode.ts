/**
 * Fails when a tracked `*.sh` script does not open with strict mode.
 *
 * shellcheck has no rule for it, so this reads the script header: the first
 * statement after the shebang and comments must be a `set` that turns on `-e`
 * and `-u`. A bash script (`#!/bin/bash`, `#!/usr/bin/env bash`) must also turn
 * on `pipefail`, on that line or on a `set -o pipefail` line within the first
 * 25 statements (a script that checks it runs under bash first). A POSIX
 * `#!/bin/sh` script cannot rely on `pipefail`, so `set -eu` suffices.
 *
 * `strict-mode-exemptions.json` records scripts that cannot run under strict
 * mode, with the reason. It only shrinks: an entry for a script that now passes
 * or no longer exists fails the check, so an exemption expires with its cause.
 * The file list is the one `bun run shellcheck` reads.
 *
 *   bun run check-shell-strict-mode
 */

import path from "node:path";
import { z } from "zod";

import { trackedShellScripts } from "../../tools/shellcheck.ts";

const ROOT = path.resolve(import.meta.dir, "..", "..", "..");
const PIPEFAIL_WINDOW = 25;

const ExemptionsSchema = z.record(z.string(), z.string().min(1));

type SetOptions = {
  readonly letters: Set<string>;
  readonly names: Set<string>;
};

/** The short flags a `-abc` token turns on, or none when it is not a flag token. */
function flagLetters(token: string): string[] {
  return /^-[A-Za-z]+$/u.test(token) ? token.slice(1).split("") : [];
}

/** Short flags and `-o name` options one `set` command turns on. */
export function parseSet(line: string): SetOptions | undefined {
  const text = line.trim();
  if (!/^set\s/u.test(text)) return undefined;
  const tokens = text.slice(3).trim().split(/\s+/u);
  const letters = new Set(tokens.flatMap((token) => flagLetters(token)));
  const names = new Set(
    tokens.flatMap((token, index) => {
      const name = tokens[index + 1];
      return name !== undefined && flagLetters(token).at(-1) === "o"
        ? [name]
        : [];
    }),
  );
  return { letters, names };
}

/** Why a script does not open with strict mode, or undefined when it does. */
export function strictModeProblem(source: string): string | undefined {
  const lines = source.split("\n");
  const bash = /^#!.*\bbash\b/u.test(lines[0] ?? "");
  const statements = lines
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
  const first = statements[0];
  const options = first === undefined ? undefined : parseSet(first);
  if (options === undefined) {
    return `first statement is not \`set\` (found: ${first ?? "nothing"})`;
  }
  if (!options.letters.has("e") || !options.letters.has("u")) {
    return `first \`set\` must enable -e and -u (found: ${first ?? ""})`;
  }
  if (!bash) return undefined;
  const pipefail =
    options.names.has("pipefail") ||
    statements
      .slice(0, PIPEFAIL_WINDOW)
      .some((statement) => /\bset\s+-o\s+pipefail\b/u.test(statement));
  return pipefail ? undefined : "bash script does not enable pipefail";
}

export type StrictModeResult = {
  readonly failures: readonly string[];
  readonly checked: number;
};

export function evaluate(
  sources: ReadonlyMap<string, string>,
  exemptions: Readonly<Record<string, string>>,
  problemOf: (source: string) => string | undefined = strictModeProblem,
  scriptKind = "shell",
): StrictModeResult {
  const failures: string[] = [];
  for (const [file, source] of sources) {
    const problem = problemOf(source);
    const exempt = exemptions[file] !== undefined;
    if (problem !== undefined && !exempt) failures.push(`${file}: ${problem}`);
    if (problem === undefined && exempt) {
      failures.push(
        `${file}: now passes; remove it from strict-mode-exemptions.json`,
      );
    }
  }
  for (const file of Object.keys(exemptions)) {
    if (!sources.has(file)) {
      failures.push(
        `${file}: exempted but not a tracked ${scriptKind} script; remove the entry`,
      );
    }
  }
  return { failures, checked: sources.size };
}

export async function runStrictModeGate(config: {
  readonly name: string;
  readonly scriptKind: string;
  readonly files: readonly string[];
  readonly exemptionsFile: string;
  readonly problemOf: (source: string) => string | undefined;
  readonly hint: string;
}): Promise<void> {
  if (config.files.length === 0) {
    throw new Error(`${config.name}: no ${config.scriptKind} scripts found`);
  }
  const sources = new Map(
    await Promise.all(
      config.files.map(
        async (file) =>
          [file, await Bun.file(path.join(ROOT, file)).text()] as const,
      ),
    ),
  );
  const exemptions = ExemptionsSchema.parse(
    await Bun.file(config.exemptionsFile).json(),
  );
  const { failures, checked } = evaluate(
    sources,
    exemptions,
    config.problemOf,
    config.scriptKind,
  );
  const exempt = Object.keys(exemptions).length;
  if (failures.length > 0) {
    for (const failure of failures) console.error(`FAIL ${failure}`);
    console.error(
      `\n${config.name}: FAIL (${failures.length.toString()} of ${checked.toString()} scripts). ${config.hint}`,
    );
    process.exit(1);
  }
  console.log(
    `${config.name}: OK (${checked.toString()} scripts, ${exempt.toString()} exempt)`,
  );
}

/** Read every tracked `.sh` file and the exemptions, and evaluate them. */
export async function checkRepository(): Promise<{
  failures: readonly string[];
  checked: number;
  exempt: number;
}> {
  const scripts = await trackedShellScripts();
  const files = scripts.filter((file) => file.endsWith(".sh"));
  if (files.length === 0) {
    throw new Error("check-shell-strict-mode: no shell scripts found");
  }
  const sources = new Map(
    await Promise.all(
      files.map(
        async (file) =>
          [file, await Bun.file(path.join(ROOT, file)).text()] as const,
      ),
    ),
  );
  const exemptions = ExemptionsSchema.parse(
    await Bun.file(`${import.meta.dir}/strict-mode-exemptions.json`).json(),
  );
  return {
    ...evaluate(sources, exemptions),
    exempt: Object.keys(exemptions).length,
  };
}

if (import.meta.main) {
  const { failures, checked, exempt } = await checkRepository();
  if (failures.length > 0) {
    for (const failure of failures) console.error(`FAIL ${failure}`);
    console.error(
      `\ncheck-shell-strict-mode: FAIL (${String(failures.length)} of ${String(checked)} scripts). Open the script with \`set -euo pipefail\` (\`set -eu\` under #!/bin/sh).`,
    );
    process.exit(1);
  }
  console.log(
    `check-shell-strict-mode: OK (${String(checked)} scripts, ${String(exempt)} exempt)`,
  );
}
