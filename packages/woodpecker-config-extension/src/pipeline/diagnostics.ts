import { shellQuote } from "#src/pipeline/shell/quote.ts";

/** Workflows whose task diagnostics `scripts/ci/run-with-diagnostics.ts` retains. */
export type DiagnosticWorkflow =
  | "verify"
  | "playwright-e2e"
  | "playwright-apps-e2e"
  | "playwright-media-e2e"
  | "alert-dashboard-sqlite"
  | "verify-extended"
  | "verify-coverage-nightly"
  | "verify-browser-coverage-nightly"
  | "paper-smoke-nightly"
  | "paper-e2e-nightly"
  | "paper-full-nightly"
  | "design-audit-nightly"
  | "scout-design-audit-nightly";

/** Wrap a shell body for execution inside `run-with-diagnostics.ts` after bootstrap. */
export function diagnosticBodyCommand(
  workflow: DiagnosticWorkflow,
  body: readonly string[],
): string {
  return `bun --no-install scripts/ci/run-with-diagnostics.ts ${workflow} -- bash -euo pipefail -c ${shellQuote(body.join("\n"))}`;
}

/** Toolchain bootstrap must run before Bun's shim can load the wrapper. */
export function diagnosticCommands(
  workflow: DiagnosticWorkflow,
  commands: readonly string[],
): string[] {
  const [bootstrap, ...body] = commands;
  if (bootstrap === undefined)
    throw new Error("Diagnostic workflow requires toolchain bootstrap");
  return [bootstrap, diagnosticBodyCommand(workflow, body)];
}
