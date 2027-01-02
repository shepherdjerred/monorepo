import { run } from "../lib/run.ts";
import { trackedPythonScripts } from "./python-scripts.ts";

// renovate: datasource=pypi depName=ruff
export const RUFF_VERSION = "0.17.6";

/**
 * Every ruff invocation of the Python gate, in order. `ruff check` enforces the
 * lint rules (including RUF100, which fails a stale `# noqa`); `ruff format
 * --check` fails any file the formatter would change. Both run from the
 * repository root so nested configs (which must `extend` the root) apply. ruff
 * finds `.py` files itself; `scripts` names the Python with no extension.
 */
export function ruffCommands(scripts: readonly string[]): string[][] {
  return [
    ["ruff", "check", ".", ...scripts],
    ["ruff", "format", "--check", ".", ...scripts],
  ];
}

export async function checkRuff(deps?: {
  readonly run?: typeof run;
}): Promise<void> {
  const exec = deps?.run ?? run;
  for (const command of ruffCommands(await trackedPythonScripts(deps))) {
    await exec(command);
  }
}

if (import.meta.main) {
  await checkRuff();
}
