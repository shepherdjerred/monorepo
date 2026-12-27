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

const FINANCE_HELP = `Usage: toolkit finance <auth|status|import-monarch|providers> [options]
Commands: auth <provider> | status | import-monarch | providers
Flags: --dry-run, --json, --url <url> (default ${DEFAULT_FINANCE_URL}), --transactions <path>, --balances <path>
Security: writes target '${FINANCES_AUTOMATION_VAULT}' only; passwords/TOTP/Okta forbidden. Exit: 0 ok, 2 error.`;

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
      `Error: ${error instanceof Error ? error.message : String(error)}\nRun \`toolkit finance --help\` for usage.`,
    );
    return null;
  }
}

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

export async function handleFinanceCommand(
  subcommand: string | undefined,
  args: string[],
): Promise<void> {
  if (
    subcommand === undefined ||
    subcommand === "" ||
    subcommand === "--help" ||
    subcommand === "-h" ||
    subcommand === "help" ||
    args.includes("--help") ||
    args.includes("-h")
  ) {
    console.log(FINANCE_HELP);
    return;
  }
  const parsed = parseFinanceFlags(args);
  if (parsed === null) {
    process.exitCode = FINANCE_EXIT_CODES.error;
    return;
  }
  const v = parsed.values;
  switch (subcommand) {
    case "auth":
      process.exitCode = await financeAuthCommand(parsed.positionals[0], {
        dryRun: v["dry-run"],
        json: v.json,
      });
      return;
    case "status":
      process.exitCode = await financeStatusCommand({
        url: v.url,
        json: v.json,
      });
      return;
    case "import-monarch":
      process.exitCode = await financeImportMonarchCommand({
        transactions: v.transactions,
        balances: v.balances,
        url: v.url,
        dryRun: v["dry-run"],
        json: v.json,
      });
      return;
    case "providers":
      process.exitCode = runProvidersList(v.json);
      return;
    default:
      console.error(
        `Error: unknown finance subcommand '${subcommand}'.\nRun \`toolkit finance --help\` for usage.`,
      );
      process.exitCode = FINANCE_EXIT_CODES.error;
  }
}
