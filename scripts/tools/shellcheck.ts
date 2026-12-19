import { run } from "../lib/run.ts";
import { isShellcheckCandidate } from "../misc/migration-core.ts";
import { trackedExistingFiles } from "../lib/tracked-files.ts";
import { needsShebang } from "./quality-ratchet-files.ts";

/**
 * A POSIX-family shebang shellcheck can read (`sh`, `bash`, `dash`, `ksh`).
 * zsh and fish scripts are not shellcheck's to lint.
 */
export function isShellcheckShebang(firstLine: string): boolean {
  return /^#!\s*(?:\S*\/)?(?:env\s+(?:-\S+\s+)*)?(?:ba|da|k)?sh(?:\s|$)/u.test(
    firstLine,
  );
}

/** True when the path is named like a shell script shellcheck should read. */
export function isShellcheckNamed(path: string): boolean {
  return (
    isShellcheckCandidate(path) &&
    (path.endsWith(".sh") ||
      path.startsWith(
        "packages/dotfiles/dot_local/share/agent-bin/executable_",
      ))
  );
}

/**
 * True when only the shebang can say whether the file is shell: an extensionless
 * tracked file outside `sandbox/` and the vendored trees.
 */
export function isShellcheckShebangCandidate(path: string): boolean {
  return (
    !path.startsWith("sandbox/") &&
    isShellcheckCandidate(path) &&
    needsShebang(path)
  );
}

async function readFirstLine(path: string): Promise<string> {
  const head = await Bun.file(path).slice(0, 256).text();
  return head.split("\n")[0] ?? "";
}

/**
 * Every tracked shell script, selected by name (`*.sh`, the agent wrappers)
 * and by shebang for extensionless files, so a script that goes on PATH under a
 * bare command name is linted too. chezmoi `.tmpl` files are Go templates, not
 * shell, and `sandbox/` shebang files are scratch.
 */
export async function trackedShellScripts(): Promise<string[]> {
  const tracked = await trackedExistingFiles();
  const byName = tracked.filter((path) => isShellcheckNamed(path));
  const named = new Set(byName);
  const candidates = tracked.filter(
    (path) => !named.has(path) && isShellcheckShebangCandidate(path),
  );
  const matches = await Promise.all(
    candidates.map(async (path) =>
      isShellcheckShebang(await readFirstLine(path)) ? [path] : [],
    ),
  );
  const byShebang = matches.flat();
  return [...byName, ...byShebang].toSorted();
}

export async function checkShellScripts(): Promise<void> {
  const files = await trackedShellScripts();
  // Non-vacuity guard: this repository ships shell, so an empty list means the
  // discovery rules broke, not that there is nothing to check.
  if (files.length === 0) {
    throw new Error(
      "shellcheck: no shell scripts found; the discovery rules are broken",
    );
  }
  // Every severity gates; `.shellcheckrc` at the repository root holds the
  // checks and directives.
  await run(["shellcheck", ...files]);
}

if (import.meta.main) {
  await checkShellScripts();
}
