import { parseArgs } from "node:util";
import {
  createAgentPriorityClient,
  PRIORITY_VALUES,
  PriorityValueSchema,
  type AgentPriorityClient,
  type PriorityState,
  type PriorityValue,
} from "#lib/agent/herdr/priority.ts";
import { renderTable } from "#commands/agent-format.ts";
import { required } from "#commands/tracker/options.ts";

type PriorityClientFactory = (
  baseUrl: string | undefined,
) => Promise<Pick<AgentPriorityClient, "list" | "get" | "set" | "clear">>;

function parseExpectedRevision(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^\d+$/u.test(raw)) {
    throw new Error("--expected-revision must be a non-negative integer");
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed)) {
    throw new TypeError(
      "--expected-revision must be a safe non-negative integer",
    );
  }
  return parsed;
}

function parsePriorityValue(raw: string): PriorityValue {
  const parsed = PriorityValueSchema.safeParse(raw.trim().toLowerCase());
  if (!parsed.success) {
    throw new Error(
      `Invalid priority "${raw}": expected one of ${PRIORITY_VALUES.join(", ")}`,
    );
  }
  return parsed.data;
}

function parseAddressTarget(
  positionals: readonly string[],
  valueIndexForSplit: boolean,
): {
  readonly coreId: string;
  readonly terminalId: string;
  readonly restIndex: number;
} {
  const first = required(
    positionals[1],
    "Herdr target (<coreId> <terminalId> or <coreId>/<terminalId>)",
  );
  const slash = first.indexOf("/");
  if (slash !== -1 && (valueIndexForSplit || positionals[2] === undefined)) {
    return {
      coreId: first.slice(0, slash),
      terminalId: first.slice(slash + 1),
      restIndex: 2,
    };
  }
  const second = required(positionals[2], "Herdr terminalId (e.g. t7 or t16w)");
  return { coreId: first, terminalId: second, restIndex: 3 };
}

function formatPriorityTable(items: readonly PriorityState[]): string {
  if (items.length === 0) return "No terminal priorities recorded.";
  return renderTable([
    ["TARGET", "PRIORITY", "REV", "MACHINE", "TITLE", "UPDATED"],
    ...items.map((item) => [
      `${item.coreId}/${item.terminalId}`,
      item.priority ?? "-",
      String(item.revision),
      item.machineName ?? "-",
      item.title ?? "-",
      item.updatedAt === null
        ? "-"
        : item.updatedAt.slice(0, 19).replace("T", " "),
    ]),
  ]);
}

function formatPriorityState(state: PriorityState, applied?: boolean): string {
  const status =
    applied === false
      ? "conflict (revision mismatch)"
      : (state.priority ?? (state.ended ? "cleared (ended)" : "unset"));
  const title = state.title === undefined ? "" : ` — ${state.title}`;
  return `${state.coreId}/${state.terminalId}: ${status} (rev ${String(state.revision)})${title}`;
}

async function runPriorityList(
  client: Pick<AgentPriorityClient, "list">,
  options: { readonly core?: string | undefined; readonly json: boolean },
): Promise<void> {
  const all = await client.list();
  const priorities =
    options.core === undefined
      ? all
      : all.filter((item) => item.coreId === options.core);
  console.log(
    options.json
      ? JSON.stringify({ priorities })
      : formatPriorityTable(priorities),
  );
}

async function runPriorityGet(
  client: Pick<AgentPriorityClient, "get">,
  positionals: readonly string[],
  json: boolean,
): Promise<void> {
  const { coreId, terminalId } = parseAddressTarget(positionals, false);
  const state = await client.get(coreId, terminalId);
  console.log(json ? JSON.stringify({ state }) : formatPriorityState(state));
}

async function runPrioritySet(
  client: Pick<AgentPriorityClient, "set">,
  positionals: readonly string[],
  options: {
    readonly title?: string | undefined;
    readonly machineName?: string | undefined;
    readonly expectedRevision?: number | undefined;
    readonly json: boolean;
  },
): Promise<void> {
  const { coreId, terminalId, restIndex } = parseAddressTarget(
    positionals,
    true,
  );
  const priority = parsePriorityValue(
    required(positionals[restIndex], `Priority (${PRIORITY_VALUES.join("|")})`),
  );
  const result = await client.set(coreId, terminalId, {
    priority,
    title: options.title,
    machineName: options.machineName,
    expectedRevision: options.expectedRevision,
  });
  console.log(
    options.json
      ? JSON.stringify(result)
      : formatPriorityState(result.state, result.applied),
  );
  if (!result.applied) process.exitCode = 1;
}

async function runPriorityClear(
  client: Pick<AgentPriorityClient, "clear">,
  positionals: readonly string[],
  options: {
    readonly expectedRevision?: number | undefined;
    readonly ended: boolean;
    readonly json: boolean;
  },
): Promise<void> {
  const { coreId, terminalId } = parseAddressTarget(positionals, false);
  const result = await client.clear(coreId, terminalId, {
    expectedRevision: options.expectedRevision,
    ...(options.ended ? { ended: true } : {}),
  });
  console.log(
    options.json
      ? JSON.stringify(result)
      : formatPriorityState(result.state, result.applied),
  );
  if (!result.applied) process.exitCode = 1;
}

export async function handlePrioritySubcommand(
  args: string[],
  openClient: PriorityClientFactory = (baseUrl) =>
    createAgentPriorityClient({ baseUrl }),
): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: { type: "boolean", default: false },
      "agents-url": { type: "string" },
      core: { type: "string" },
      title: { type: "string" },
      machine: { type: "string" },
      "machine-name": { type: "string" },
      "expected-revision": { type: "string" },
      ended: { type: "boolean", default: false },
    },
  });
  const sub = required(
    positionals[0],
    "priority subcommand (list | get | set | clear)",
  );
  const expectedRevision = parseExpectedRevision(values["expected-revision"]);
  const client = await openClient(values["agents-url"]);
  switch (sub) {
    case "list":
    case "ls":
      await runPriorityList(client, { core: values.core, json: values.json });
      return;
    case "get":
      await runPriorityGet(client, positionals, values.json);
      return;
    case "set":
      await runPrioritySet(client, positionals, {
        title: values.title,
        machineName: values["machine-name"] ?? values.machine,
        expectedRevision,
        json: values.json,
      });
      return;
    case "clear":
    case "delete":
      await runPriorityClear(client, positionals, {
        expectedRevision,
        ended: values.ended,
        json: values.json,
      });
      return;
    default:
      throw new Error(`Unknown agent priority subcommand: ${sub}`);
  }
}
