import { parseArgs } from "node:util";
import { classifyPullRequestOwnership } from "@shepherdjerred/agent-identity/pr-ownership";
import type { MergeQueueBatchInput } from "@shepherdjerred/agent-identity/pr-ownership-contract";
import { AgentKeySchema } from "@shepherdjerred/agent-identity/schema";
import { createAgentsClient } from "#lib/agent/client-config.ts";
import type { AgentsClient } from "#lib/agent/client.ts";
import {
  listOpenMonorepoPullRequestsDetailed,
  prOwnershipReportToOrphans,
  type DetailedOpenPullRequestLookup,
} from "./pr/ownership/github.ts";
import {
  fetchMergeQueueBatches,
  loadRegistryOwnershipInputs,
  type PrOrphansAgentsPort,
} from "./pr/ownership/orphans.ts";
import { required } from "./tracker/options.ts";
import { formatOrphans, formatOwnership } from "./agent-format.ts";
import { agentOrphans, agentOwnership } from "./agent-ops.ts";

type ClientFactory<T> = (baseUrl: string | undefined) => Promise<T>;

export type OrphansAgentsClient = Pick<AgentsClient, "orphans"> &
  Partial<PrOrphansAgentsPort>;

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

function extractClassifierPort(
  client: OrphansAgentsClient,
): PrOrphansAgentsPort | null {
  if (
    client.list === undefined ||
    client.listLinksByKind === undefined ||
    client.listWorktrees === undefined
  ) {
    return null;
  }
  return {
    list: client.list.bind(client),
    listLinksByKind: client.listLinksByKind.bind(client),
    listWorktrees: client.listWorktrees.bind(client),
  };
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
  readonly openClient?: ClientFactory<OrphansAgentsClient> | undefined;
  readonly listOpenPullRequestsDetailed?:
    | (() => Promise<DetailedOpenPullRequestLookup>)
    | undefined;
  readonly listMergeBatches?:
    | (() => Promise<readonly MergeQueueBatchInput[]>)
    | undefined;
};

async function readMergeBatchesSafely(
  deps: OrphansCommandDeps,
): Promise<readonly MergeQueueBatchInput[]> {
  try {
    return deps.listMergeBatches === undefined
      ? await fetchMergeQueueBatches(undefined, 8000)
      : await deps.listMergeBatches();
  } catch {
    return [];
  }
}

async function resolveGitHubFirstPrOrphans(
  client: PrOrphansAgentsPort,
  lookup: Extract<DetailedOpenPullRequestLookup, { readonly ok: true }>,
  limit: number | undefined,
  deps: OrphansCommandDeps,
) {
  const [registry, mergeBatches] = await Promise.all([
    loadRegistryOwnershipInputs(client),
    readMergeBatchesSafely(deps),
  ]);
  const report = classifyPullRequestOwnership({
    openPrs: lookup.prs,
    links: registry.links,
    agents: registry.agents,
    mergeBatches,
    worktrees: registry.worktrees,
  });
  return {
    kind: "pr" as const,
    items: prOwnershipReportToOrphans(
      report,
      registry.links,
      registry.agents,
      limit,
    ),
  };
}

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
  if (kind === "worktree") {
    const result = await agentOrphans(client, {
      kind,
      ...(limit === undefined ? {} : { limit }),
    });
    printPayload(values.json, result, formatOrphans(result));
    return;
  }

  const lookup = await (
    deps.listOpenPullRequestsDetailed ?? listOpenMonorepoPullRequestsDetailed
  )();
  if (!lookup.ok) {
    console.error(lookup.warning);
    const fallback = await agentOrphans(client, {
      kind: "pr",
      ...(limit === undefined ? {} : { limit }),
    });
    printPayload(values.json, fallback, formatOrphans(fallback));
    return;
  }
  const classifierPort = extractClassifierPort(client);
  if (classifierPort !== null) {
    const classified = await resolveGitHubFirstPrOrphans(
      classifierPort,
      lookup,
      limit,
      deps,
    );
    printPayload(values.json, classified, formatOrphans(classified));
    return;
  }
  const fallback = await agentOrphans(client, {
    kind: "pr",
    ...(limit === undefined ? {} : { limit }),
  });
  printPayload(values.json, fallback, formatOrphans(fallback));
}
