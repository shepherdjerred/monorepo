import { run } from "../lib/run.ts";
import { readFirstLine, trackedExistingFiles } from "../lib/tracked-files.ts";
import {
  isShellcheckNamed,
  isShellcheckShebang,
  isShellcheckShebangCandidate,
} from "./shell-files.ts";
import { checkTrackedInlineShell } from "./shellcheck-inline.ts";

/**
 * Every tracked shell script, selected by name (`*.sh`, the agent wrappers)
 * and by shebang for extensionless files, so a script that goes on PATH under a
 * bare command name is linted too. chezmoi `.tmpl` files are Go templates, not
 * shell, and `sandbox/` shebang files are scratch.
 */
export async function trackedShellScripts(
  trackedFiles?: readonly string[],
  deps?: { readonly run?: typeof run },
): Promise<string[]> {
  const tracked = trackedFiles ?? (await trackedExistingFiles([], deps?.run));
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

export async function checkShellScripts(deps?: {
  readonly run?: typeof run;
}): Promise<void> {
  const exec = deps?.run ?? run;
  const tracked = await trackedExistingFiles([], exec);
  const files = await trackedShellScripts(tracked, deps);
  // Non-vacuity guard: this repository ships shell, so an empty list means the
  // discovery rules broke, not that there is nothing to check.
  if (files.length === 0) {
    throw new Error(
      "shellcheck: no shell scripts found; the discovery rules are broken",
    );
  }
  // Every severity gates; `.shellcheckrc` at the repository root holds the
  // checks and directives.
  await exec(["shellcheck", ...files]);
  const inline = await checkTrackedInlineShell(tracked);
  if (inline.failures.length > 0) {
    for (const failure of inline.failures) {
      console.error(`FAIL ${failure}`);
    }
    throw new Error(
      `shellcheck: inline shell check failed (${inline.failures.length.toString()} finding(s) across ${inline.checkedBlocks.toString()} block(s))`,
    );
  }
}

if (import.meta.main) {
  await checkShellScripts();
}
