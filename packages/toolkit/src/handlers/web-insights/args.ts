import { parseArgs } from "node:util";

export function isWebInsightsHelpRequested(
  subcommand: string | undefined,
  args: readonly string[],
): boolean {
  return (
    subcommand === undefined ||
    subcommand.length === 0 ||
    subcommand === "--help" ||
    subcommand === "-h" ||
    args.includes("--help") ||
    args.includes("-h")
  );
}

export function requireSiteFlag(
  site: string | undefined,
  usage: string,
): string {
  if (site === undefined || site.trim().length === 0) {
    throw new Error(`--site is required. Usage: ${usage}`);
  }
  return site.trim();
}

export function parseJsonOnlyFlags(
  args: string[],
  usage: string,
): { readonly json: boolean } {
  const { values, positionals } = parseArgs({
    args,
    options: {
      json: { type: "boolean", default: false },
    },
    allowPositionals: true,
    strict: true,
  });
  if (positionals.length > 0) {
    throw new Error(
      `Unexpected positional argument: ${positionals.join(" ")}. Usage: ${usage}`,
    );
  }
  return { json: values.json };
}
