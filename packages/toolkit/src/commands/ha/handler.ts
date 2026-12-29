import { parseArgs } from "node:util";
import {
  HA_EXIT_CODES,
  haServicesCommand,
  haStateCommand,
  haStatesCommand,
  haStatusCommand,
  type HaCommonOptions,
} from "#commands/ha/ha.ts";
import {
  haAutomationsCommand,
  haCallCommand,
  haFireCommand,
} from "#commands/ha/ha-mutations.ts";
import {
  haHistoryCommand,
  haLogbookCommand,
  haTemplateCommand,
} from "#commands/ha/ha-queries.ts";
import { DEFAULT_HA_URL } from "#lib/ha/client.ts";

const HA_HELP = `Usage: toolkit ha <command> [arguments] [options]

Inspect and control Home Assistant via @shepherdjerred/home-assistant.

Commands:
  status                                  Show HA version, location, and entity counts by domain
  states [--domain <d>] [--search <q>] [--state <s>]
                                          List entities and states
  state <entity_id>                       Show one entity's state and attributes
  services [--domain <d>]                 List available service domains and actions
  call <domain.service> [--entity <id>...] [--data '<json>'] [--return-response] [--dry-run]
                                          Call a Home Assistant service
  fire <event_type> [--data '<json>'] [--dry-run]
                                          Fire a Home Assistant event
  history <entity_id> [--hours <n>]       Show state transitions (default: 24h)
  logbook [--entity <id>] [--hours <n>]   Show logbook entries (default: 6h)
  template <jinja>                        Render a Home Assistant Jinja2 template
  automations <list|trigger|enable|disable> [automation.id] [--dry-run]
                                          List or manage automations

Common options:
  --json                                  Print machine-readable JSON
  --url <url>                             Override HA URL (default: ${DEFAULT_HA_URL})
  --token <token>                         Override HA long-lived access token

Credentials resolve from --token, then HA_TOKEN / HOMEASSISTANT_TOKEN env vars,
then toolkit's 1Password broker (Homelab vault). Exit codes: 0 ok, 2 error.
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

function parseHaFlags(args: string[]) {
  try {
    return parseArgs({
      args,
      options: {
        json: { type: "boolean", default: false },
        url: { type: "string" },
        token: { type: "string" },
        domain: { type: "string" },
        search: { type: "string" },
        state: { type: "string" },
        entity: { type: "string", multiple: true },
        data: { type: "string" },
        hours: { type: "string" },
        "dry-run": { type: "boolean", default: false },
        "return-response": { type: "boolean", default: false },
      },
      allowPositionals: true,
    });
  } catch (error) {
    console.error(
      `Error: ${error instanceof Error ? error.message : String(error)}`,
    );
    console.error("Run `toolkit ha --help` for usage.");
    return null;
  }
}

type ParsedHaFlags = NonNullable<ReturnType<typeof parseHaFlags>>;
type HaDispatchFn = (
  common: HaCommonOptions,
  parsed: ParsedHaFlags,
) => Promise<number>;

function parseHours(raw: string | undefined): number | undefined {
  return raw === undefined ? undefined : Number(raw);
}

const HA_SUBCOMMAND_DISPATCH: Readonly<Record<string, HaDispatchFn>> = {
  status: (common) => haStatusCommand(common),
  states: (common, parsed) =>
    haStatesCommand({
      ...common,
      domain: parsed.values.domain,
      search: parsed.values.search,
      stateFilter: parsed.values.state,
    }),
  state: (common, parsed) => haStateCommand(parsed.positionals[0], common),
  services: (common, parsed) =>
    haServicesCommand({ ...common, domain: parsed.values.domain }),
  call: (common, parsed) =>
    haCallCommand(parsed.positionals[0], {
      ...common,
      entities: parsed.values.entity,
      dataJson: parsed.values.data,
      dryRun: parsed.values["dry-run"],
      returnResponse: parsed.values["return-response"],
    }),
  fire: (common, parsed) =>
    haFireCommand(parsed.positionals[0], {
      ...common,
      dataJson: parsed.values.data,
      dryRun: parsed.values["dry-run"],
    }),
  history: (common, parsed) =>
    haHistoryCommand(parsed.positionals[0], {
      ...common,
      hours: parseHours(parsed.values.hours),
    }),
  logbook: (common, parsed) =>
    haLogbookCommand({
      ...common,
      entity: parsed.values.entity?.[0],
      hours: parseHours(parsed.values.hours),
    }),
  template: (common, parsed) =>
    haTemplateCommand(parsed.positionals.join(" "), common),
  automations: (common, parsed) =>
    haAutomationsCommand(parsed.positionals[0], parsed.positionals[1], {
      ...common,
      dataJson: parsed.values.data,
      dryRun: parsed.values["dry-run"],
    }),
};

const HA_ALIASES: Readonly<Record<string, string>> = {
  ls: "states",
  list: "states",
  get: "state",
  automation: "automations",
};

export async function handleHaCommand(
  subcommand: string | undefined,
  args: string[],
): Promise<void> {
  if (isHelpRequest(subcommand, args)) {
    console.log(HA_HELP);
    return;
  }
  const parsed = parseHaFlags(args);
  if (parsed === null) {
    process.exitCode = HA_EXIT_CODES.error;
    return;
  }
  const raw = subcommand ?? "";
  const canonical = HA_ALIASES[raw] ?? raw;
  const handler = HA_SUBCOMMAND_DISPATCH[canonical];
  if (handler === undefined) {
    console.error(`Error: unknown ha subcommand '${raw}'.`);
    console.error("Run `toolkit ha --help` for usage.");
    process.exitCode = HA_EXIT_CODES.error;
    return;
  }
  const common: HaCommonOptions = {
    json: parsed.values.json,
    url: parsed.values.url,
    token: parsed.values.token,
  };
  process.exitCode = await handler(common, parsed);
}
