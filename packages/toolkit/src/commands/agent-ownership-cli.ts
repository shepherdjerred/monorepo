import { parseArgs } from "node:util";
import { AgentKeySchema } from "@shepherdjerred/agent-identity/schema";
import { createAgentsClient } from "#lib/agent/client-config.ts";
import type { AgentsClient } from "#lib/agent/client.ts";
import {
  listOpenMonorepoPullRequests,
  retainOpenMonorepoPullRequests,
  type OpenPullRequestLookup,
} from "#lib/agent/orphans.ts";
import { required } from "./tracker/options.ts";
import { formatOrphans, formatOwnership } from "./agent-format.ts";
import { agentOrphans, agentOwnership } from "./agent-ops.ts";

type ClientFactory<T> = (baseUrl: string | undefined) => Promise<T>;

function printPayload(json: boolean, payload: unknown, text: string): void {
  console.log(json ? JSON.stringify(payload) : text);
}

function parseOrphanLimit(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > 200) {
    throw new Error("--limit must be an integer from 1 to 200");
  }
  return parsed;
}

function parseOrphanKind(raw: string | undefined): "worktree" | "pr" {
  if (raw === "worktree" || raw === "pr") return raw;
  throw new Error('--kind must be "worktree" or "pr"');
}

export async function handleOwnershipSubcommand(
  args: string[],
  openClient: ClientFactory<Pick<AgentsClient, "ownership">> = (baseUrl) =>
    createAgentsClient({ baseUrl }),
): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: { type: "boolean", default: false },
      "agents-url": { type: "string" },
    },
  });
  const key = required(positionals[0], "Agent key");
  const parsed = AgentKeySchema.safeParse(key);
  if (!parsed.success) throw new Error(`Invalid agent key: ${key}`);
  const client = await openClient(values["agents-url"]);
  const result = await agentOwnership(client, parsed.data);
  printPayload(values.json, result, formatOwnership(result));
}

export type OrphansCommandDeps = {
  readonly openClient?:
    | ClientFactory<Pick<AgentsClient, "orphans">>
    | undefined;
  readonly listOpenPullRequests?:
    | (() => Promise<OpenPullRequestLookup>)
    | undefined;
};

export async function handleOrphansSubcommand(
  args: string[],
  deps: OrphansCommandDeps = {},
): Promise<void> {
  const { values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: { type: "boolean", default: false },
      kind: { type: "string" },
      limit: { type: "string" },
      "agents-url": { type: "string" },
    },
  });
  const kind = parseOrphanKind(values.kind);
  const limit = parseOrphanLimit(values.limit);
  const openClient =
    deps.openClient ?? ((baseUrl) => createAgentsClient({ baseUrl }));
  const client = await openClient(values["agents-url"]);
  const result = await agentOrphans(client, {
    kind,
    ...(limit === undefined ? {} : { limit }),
  });
  if (kind === "worktree" || result.kind !== "pr") {
    printPayload(values.json, result, formatOrphans(result));
    return;
  }
  const lookup = await (
    deps.listOpenPullRequests ?? listOpenMonorepoPullRequests
  )();
  if (!lookup.ok) {
    console.error(lookup.warning);
    printPayload(values.json, result, formatOrphans(result));
    return;
  }
  const filtered = {
    kind: "pr" as const,
    items: retainOpenMonorepoPullRequests(result.items, lookup.numbers),
  };
  printPayload(values.json, filtered, formatOrphans(filtered));
}
