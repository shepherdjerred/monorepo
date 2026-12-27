import { parseArgs } from "node:util";
import {
  FINANCE_EXIT_CODES,
  financeAuthCommand,
} from "#commands/finance/auth.ts";
import { financeImportMonarchCommand } from "#commands/finance/import-monarch.ts";
import {
  FINANCES_AUTOMATION_VAULT,
  listFinanceProviders,
} from "#commands/finance/providers.ts";
import {
  DEFAULT_FINANCE_URL,
  financeStatusCommand,
} from "#commands/finance/status.ts";

export const FINANCE_HELP = `Usage: toolkit finance <auth|status|import-monarch|providers> [options]

On-demand personal MacBook authentication, connector health inspection, and Monarch CSV import.

Commands:
  auth <provider>                Refresh tokens/session bundles and store ONLY in ${FINANCES_AUTOMATION_VAULT}
  status                         Query finance service sync.status and render connector health
  import-monarch                 Validate and import local Monarch CSV export files
  providers                      List supported finance auth providers and credential classes

Auth options:
  --dry-run                      Print target vault, item title, and instructions without invoking op
  --json                         Print machine-readable JSON on stdout

Status options:
  --url <financeUrl>             Override finance service URL (default: ${DEFAULT_FINANCE_URL})
  --json                         Print machine-readable JSON on stdout

Import Monarch options:
  --transactions <path>          Path to Monarch transactions CSV export (required)
  --balances <path>              Optional path to Monarch account balances CSV export
  --url <financeUrl>             Override finance service URL (default: ${DEFAULT_FINANCE_URL})
  --dry-run                      Validate and summarize locally without posting to finance service
  --json                         Print machine-readable JSON on stdout

Security boundary:
  All auth writes target the dedicated '${FINANCES_AUTOMATION_VAULT}' 1Password vault only.
  Raw bank passwords, TOTP/MFA seeds, and work Okta/SSO credentials are forbidden.
  Exit codes: 0 ok, 2 usage/validation/auth/network error.
`;

function isHelpRequest(
  subcommand: string | undefined,
  args: readonly string[],
): boolean {
  return (
    subcommand === undefined ||
    subcommand === "--help" ||
    subcommand === "-h" ||
    subcommand === "help" ||
    args.includes("--help") ||
    args.includes("-h")
  );
}

export function parseFinanceFlags(args: string[]) {
  try {
    return parseArgs({
      args,
      options: {
        json: { type: "boolean", default: false },
        "dry-run": { type: "boolean", default: false },
        url: { type: "string" },
        transactions: { type: "string" },
        balances: { type: "string" },
      },
      allowPositionals: true,
    });
  } catch (error) {
    console.error(
      `Error: ${error instanceof Error ? error.message : String(error)}`,
    );
    console.error("Run `toolkit finance --help` for usage.");
    return null;
  }
}

type ParsedFinanceFlags = NonNullable<ReturnType<typeof parseFinanceFlags>>;

function runProvidersList(json: boolean): number {
  const providers = listFinanceProviders();
  if (json) {
    console.log(
      JSON.stringify(
        {
          vault: FINANCES_AUTOMATION_VAULT,
          providers: providers.map((p) => ({
            id: p.id,
            displayName: p.displayName,
            credentialClass: p.credentialClass,
            vault: p.vault,
            itemTitle: p.itemTitle,
            requiresLocalBrowser: p.requiresLocalBrowser,
          })),
        },
        null,
        2,
      ),
    );
    return FINANCE_EXIT_CODES.ok;
  }
  console.log(`Vault: ${FINANCES_AUTOMATION_VAULT}`);
  for (const p of providers) {
    console.log(
      `  ${p.id.padEnd(13)} ${p.credentialClass.padEnd(22)} ${p.itemTitle}`,
    );
  }
  return FINANCE_EXIT_CODES.ok;
}

async function dispatchFinanceSubcommand(
  subcommand: string,
  parsed: ParsedFinanceFlags,
): Promise<number> {
  switch (subcommand) {
    case "auth":
      return financeAuthCommand(parsed.positionals[0], {
        dryRun: parsed.values["dry-run"],
        json: parsed.values.json,
      });
    case "status":
      return financeStatusCommand({
        url: parsed.values.url,
        json: parsed.values.json,
      });
    case "import-monarch":
      return financeImportMonarchCommand({
        transactions: parsed.values.transactions,
        balances: parsed.values.balances,
        url: parsed.values.url,
        dryRun: parsed.values["dry-run"],
        json: parsed.values.json,
      });
    case "providers":
      return runProvidersList(parsed.values.json);
    default:
      console.error(`Error: unknown finance subcommand '${subcommand}'.`);
      console.error("Run `toolkit finance --help` for usage.");
      return FINANCE_EXIT_CODES.error;
  }
}

export async function handleFinanceCommand(
  subcommand: string | undefined,
  args: string[],
): Promise<void> {
  if (isHelpRequest(subcommand, args)) {
    console.log(FINANCE_HELP);
    return;
  }
  const parsed = parseFinanceFlags(args);
  if (parsed === null) {
    process.exitCode = FINANCE_EXIT_CODES.error;
    return;
  }
  process.exitCode = await dispatchFinanceSubcommand(subcommand ?? "", parsed);
}
