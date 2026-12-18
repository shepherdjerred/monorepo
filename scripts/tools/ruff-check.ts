import { run } from "../lib/run.ts";

// renovate: datasource=pypi depName=ruff
export const RUFF_VERSION = "0.17.6";

/**
 * Every ruff invocation of the Python gate, in order. `ruff check` enforces the
 * lint rules (including RUF100, which fails a stale `# noqa`); `ruff format
 * --check` fails any file the formatter would change. Both run from the
 * repository root so nested configs (which must `extend` the root) apply.
 */
export const RUFF_COMMANDS: readonly (readonly string[])[] = [
  ["uvx", `ruff@${RUFF_VERSION}`, "check", "."],
  ["uvx", `ruff@${RUFF_VERSION}`, "format", "--check", "."],
];

export async function checkRuff(): Promise<void> {
  for (const command of RUFF_COMMANDS) {
    await run([...command]);
  }
}

if (import.meta.main) {
  await checkRuff();
}
