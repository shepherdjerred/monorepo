import type { run } from "../lib/run.ts";
import { readFirstLine, trackedExistingFiles } from "../lib/tracked-files.ts";
import { fileTypeOfShebang, needsShebang } from "./quality-ratchet-files.ts";

/**
 * True for a script with no file extension whose shebang names Python. ruff and
 * pyright discover files by extension, so these must be passed to them by path.
 */
export function isPythonScript(
  path: string,
  firstLine: string | undefined,
): boolean {
  return (
    needsShebang(path) &&
    firstLine !== undefined &&
    fileTypeOfShebang(firstLine) === "python"
  );
}

/** Every tracked extensionless Python script, sorted. */
export async function trackedPythonScripts(deps?: {
  readonly run?: typeof run;
}): Promise<string[]> {
  const tracked = await trackedExistingFiles([], deps?.run);
  const candidates = tracked.filter((path) => needsShebang(path));
  const matches = await Promise.all(
    candidates.map(async (path) =>
      isPythonScript(path, await readFirstLine(path)) ? [path] : [],
    ),
  );
  return matches.flat().toSorted();
}

/** Turbo tasks that read extensionless Python scripts and cache their result. */
const PYTHON_TASKS = ["//#ruff", "//#pyright"];

function matchesAny(globs: readonly string[], path: string): boolean {
  return globs.some((glob) => new Bun.Glob(glob).match(path));
}

/**
 * One message per script a cached Python task does not hash. No Turbo glob can
 * say "has no extension", so `turbo.json` names the scripts, and a script it
 * misses would leave the task replaying a result that never read the file.
 */
export function unhashedPythonScripts(
  scripts: readonly string[],
  inputsOf: (task: string) => readonly string[],
): string[] {
  return PYTHON_TASKS.flatMap((task) => {
    const inputs = inputsOf(task);
    const included = inputs.filter((input) => !input.startsWith("!"));
    const excluded = inputs.flatMap((input) =>
      input.startsWith("!") ? [input.slice(1)] : [],
    );
    return scripts
      .filter(
        (script) =>
          !matchesAny(included, script) || matchesAny(excluded, script),
      )
      .map(
        (script) =>
          `${script}: extensionless Python script is not in the "${task}" inputs in turbo.json, so its cached result would hide changes`,
      );
  });
}
