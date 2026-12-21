import { parseArgs } from "node:util";
import { z } from "zod";
import {
  ActorMetadataSchema,
  ReplyForumSchema,
  type ActorEnvelope,
} from "@shepherdjerred/tracker/contract";
import { createAgentsClient } from "#lib/agent/client-config.ts";
import type { AgentsClient } from "#lib/agent/client.ts";
import {
  HerdrClient,
  type HerdrLocation,
  type HerdrTerminal,
} from "#lib/agent/herdr.ts";
import {
  agentRecordToReachActor,
  chooseActor,
  parseTarget,
  resolveReach,
  type ForumLike,
  type IssueLike,
  type ReachActor,
  type ReachResult,
} from "#lib/agent/reach.ts";
import { trackerContext } from "#lib/tracker/context.ts";
import type { TrackerCommandContext } from "./tracker/issues.ts";
import { required, textInput } from "./tracker/options.ts";
import {
  AGENT_HELP,
  handleBackfillSubcommand,
  handleDaemonSubcommand,
  handleDiscoverSubcommand,
  handleIdentityHookSubcommand,
  handleLinkSubcommand,
  handleListSubcommand,
  handlePlanSubcommand,
  handleShowSubcommand,
  handleTranscriptSubcommand,
  handleUsageSubcommand,
  handleWhoamiSubcommand,
} from "./agent-cli.ts";
import { handleInspectSubcommand } from "./agent/inspect.ts";
import {
  handleOrphansSubcommand,
  handleOwnershipSubcommand,
} from "./agent-ownership-cli.ts";
import { handlePrioritySubcommand } from "./agent/priority.ts";
import { handleResumeReportSubcommand } from "./agent-resume-report.ts";

export type AgentTrackerPort = {
  issue: (identifier: string) => Promise<IssueLike>;
  forum: (identifier: string) => Promise<ForumLike>;
  actorByKey: (key: string) => Promise<ReachActor>;
  comment: (identifier: string, body: string) => Promise<void>;
  reply: (identifier: string, body: string) => Promise<void>;
  sender: () => Promise<ActorEnvelope>;
};

export type AgentDeps = {
  tracker: AgentTrackerPort;
  herdr: Pick<HerdrClient, "list" | "get" | "locations" | "send">;
  agents?: Pick<AgentsClient, "resolveTarget"> | undefined;
};

const ActorLikeSchema = z.looseObject({
  key: z.string(),
  kind: z.string(),
  name: z.string(),
  lastSeenAt: z
    .union([z.string(), z.date().transform((d) => d.toISOString())])
    .optional(),
  metadata: ActorMetadataSchema.optional(),
});

function asActor(value: unknown): ReachActor {
  const a = ActorLikeSchema.parse(value);
  return {
    key: a.key,
    kind: a.kind,
    name: a.name,
    ...(a.lastSeenAt === undefined ? {} : { lastSeenAt: a.lastSeenAt }),
    metadata: a.metadata ?? {},
  };
}

async function resolveWithDetail(
  deps: AgentDeps,
  input: Parameters<typeof resolveReach>[0],
): Promise<ReachResult> {
  const initial = resolveReach(input);
  if (
    !initial.live ||
    initial.address === null ||
    (initial.space !== null && initial.tab !== null)
  ) {
    return initial;
  }
  const detail = await deps.herdr.get(initial.address);
  return detail === null ? initial : resolveReach({ ...input, detail });
}

function senderLabelOf(sender: ActorEnvelope | null): string {
  if (sender === null) return "unknown agent";
  const address = sender.metadata.hcAddress ?? sender.metadata.hcTerminal;
  return address === undefined || address === ""
    ? sender.key
    : `${sender.key} (${address})`;
}

export function trackerPort(context: TrackerCommandContext): AgentTrackerPort {
  const { client } = context;
  return {
    issue: async (identifier) => {
      const issue = await client.issues.byIdentifier.query({ identifier });
      return {
        identifier: issue.identifier,
        title: issue.title,
        creator: asActor(issue.creator),
        assignee: issue.assignee === null ? null : asActor(issue.assignee),
      };
    },
    forum: async (identifier) => {
      const post = await client.forum.byId.query({ id: identifier });
      return {
        identifier: post.identifier,
        title: post.title,
        creator: asActor(post.creator),
        owner: post.owner === null ? null : asActor(post.owner),
      };
    },
    actorByKey: async (key) =>
      asActor(await client.actors.byKey.query({ key })),
    comment: async (identifier, body) => {
      await client.comments.create.mutate({
        actor: await context.actor(),
        identifier,
        body,
      });
    },
    reply: async (identifier, body) => {
      await client.forum.reply.mutate(
        ReplyForumSchema.parse({
          id: identifier,
          body,
          actor: await context.actor(),
        }),
      );
    },
    sender: () => context.actor(),
  };
}

type HerdrSnapshot = {
  readonly terminals: HerdrTerminal[];
  readonly machines: string[];
  readonly locations: Map<string, HerdrLocation>;
};

async function tryResolveFromRegistry(
  deps: AgentDeps,
  targetRaw: string,
  toOverride: string | undefined,
  snapshot: HerdrSnapshot,
): Promise<{
  readonly result: ReachResult | null;
  readonly error: string | null;
}> {
  if (deps.agents === undefined) return { result: null, error: null };
  try {
    const resolved = await deps.agents.resolveTarget({
      target: toOverride ?? targetRaw,
    });
    if (resolved.primaryAgent === null) return { result: null, error: null };
    const result = await resolveWithDetail(deps, {
      target: targetRaw,
      actor: agentRecordToReachActor(resolved.primaryAgent),
      role: toOverride === undefined ? resolved.matchedVia : "override",
      ...snapshot,
    });
    return { result, error: null };
  } catch (error: unknown) {
    return {
      result: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function resolveTrackerTarget(
  deps: AgentDeps,
  targetRaw: string,
  toOverride: string | undefined,
  snapshot: HerdrSnapshot,
): Promise<ReachResult> {
  const target = parseTarget(targetRaw);
  if (target.kind === "actor") {
    const actor = await deps.tracker.actorByKey(toOverride ?? target.key);
    return resolveWithDetail(deps, {
      target: targetRaw,
      actor,
      role: "actor",
      ...snapshot,
    });
  }
  const source =
    target.kind === "issue"
      ? await deps.tracker.issue(target.identifier)
      : await deps.tracker.forum(
          target.kind === "forum" ? target.identifier : targetRaw,
        );
  if (
    toOverride !== undefined &&
    toOverride !== chooseActor(source).actor.key &&
    toOverride !==
      ("assignee" in source ? source.assignee?.key : source.owner?.key) &&
    toOverride !== source.creator.key
  ) {
    const actor = await deps.tracker.actorByKey(toOverride);
    return resolveWithDetail(deps, {
      target: targetRaw,
      title: source.title,
      actor,
      role: "override",
      ...snapshot,
    });
  }
  const { actor, role } = chooseActor(source, toOverride);
  return resolveWithDetail(deps, {
    target: targetRaw,
    title: source.title,
    actor,
    role,
    ...snapshot,
  });
}

export async function agentReach(
  deps: AgentDeps,
  targetRaw: string,
  options: { to?: string | undefined } = {},
): Promise<ReachResult> {
  const target = parseTarget(targetRaw);
  const [{ terminals, machines }, locations] = await Promise.all([
    deps.herdr.list(),
    deps.herdr.locations(),
  ]);
  const snapshot: HerdrSnapshot = { terminals, machines, locations };

  if (target.kind === "terminal") {
    return resolveWithDetail(deps, {
      target: targetRaw,
      directAddress: target.address,
      ...snapshot,
    });
  }
  if (options.to !== undefined && parseTarget(options.to).kind === "terminal") {
    return resolveWithDetail(deps, {
      target: targetRaw,
      directAddress: options.to,
      ...snapshot,
    });
  }

  const fromRegistry = await tryResolveFromRegistry(
    deps,
    targetRaw,
    options.to,
    snapshot,
  );
  if (fromRegistry.result !== null) return fromRegistry.result;

  if (
    target.kind === "incident" ||
    target.kind === "pr" ||
    target.kind === "worktree"
  ) {
    return {
      ...resolveReach({ target: targetRaw, ...snapshot }),
      reason:
        fromRegistry.error === null
          ? `No agent recorded in packages/agents for ${targetRaw}.`
          : `Could not resolve ${targetRaw} via packages/agents (${fromRegistry.error}).`,
    };
  }

  return resolveTrackerTarget(deps, targetRaw, options.to, snapshot);
}

export type AgentSendResult = {
  delivered: boolean;
  forced: boolean;
  reach: ReachResult;
  fallback: "comment" | "reply" | null;
  note: string;
};

export async function agentSend(
  deps: AgentDeps,
  targetRaw: string,
  message: string,
  options: {
    to?: string | undefined;
    force?: boolean | undefined;
    fallback?: boolean | undefined;
  } = {},
): Promise<AgentSendResult> {
  const reach = await agentReach(deps, targetRaw, { to: options.to }).catch(
    (error: unknown): ReachResult => {
      if (
        !(error instanceof Error) ||
        !error.message.startsWith("Herdr discovery failed")
      ) {
        throw error;
      }
      return {
        target: targetRaw,
        title: null,
        actor: null,
        role: null,
        address: null,
        machine: null,
        live: false,
        status: null,
        app: null,
        cwd: null,
        where: null,
        space: null,
        tab: null,
        pane: null,
        sendCommand: null,
        focusCommand: null,
        reachable: false,
        reason: error.message,
      };
    },
  );
  const sender = await deps.tracker.sender().catch(() => null);
  const senderLabel = senderLabelOf(sender);
  const addressed = `from ${senderLabel} re ${targetRaw}: ${message}`;
  const force = options.force === true;
  if ((force || reach.reachable) && reach.address !== null) {
    const sent = await deps.herdr.send(reach.address, addressed, force);
    if (sent.exitCode === 0) {
      return {
        delivered: true,
        forced: force && !reach.reachable,
        reach,
        fallback: null,
        note: `Delivered to ${reach.address} via hc send.`,
      };
    }
    reach.reason = `hc send to ${reach.address} failed (${String(sent.exitCode)}): ${sent.stderr.trim() || sent.stdout.trim()}`;
  }
  const target = parseTarget(targetRaw);
  const useFallback =
    (target.kind === "issue" || target.kind === "forum") &&
    options.fallback !== false;
  if (useFallback) {
    const body = [
      `**Agent message undelivered** — ${reach.reason}`,
      "",
      `From: ${senderLabel}`,
      "",
      message,
    ].join("\n");
    if (target.kind === "issue") {
      await deps.tracker.comment(target.identifier, body);
      return {
        delivered: false,
        forced: false,
        reach,
        fallback: "comment",
        note: `Not delivered live; preserved as a comment on ${target.identifier}.`,
      };
    }
    await deps.tracker.reply(target.identifier, body);
    return {
      delivered: false,
      forced: false,
      reach,
      fallback: "reply",
      note: `Not delivered live; preserved as a reply on ${target.identifier}.`,
    };
  }
  return {
    delivered: false,
    forced: false,
    reach,
    fallback: null,
    note: reach.reason,
  };
}

async function handleReachOrSend(
  action: "reach" | "send",
  args: string[],
): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: { type: "boolean", default: false },
      url: { type: "string" },
      "agents-url": { type: "string" },
      "actor-key": { type: "string" },
      "actor-kind": { type: "string" },
      "actor-name": { type: "string" },
      to: { type: "string" },
      force: { type: "boolean", default: false },
      "no-fallback": { type: "boolean", default: false },
      body: { type: "string" },
      "body-file": { type: "string" },
    },
  });
  const [context, agents] = await Promise.all([
    trackerContext(values),
    createAgentsClient({
      baseUrl: values["agents-url"],
      timeoutMs: 3000,
    }).catch(() => null),
  ]);
  const deps: AgentDeps = {
    tracker: trackerPort({
      client: context.client,
      url: context.url,
      actor: context.actor,
    }),
    herdr: new HerdrClient(),
    ...(agents === null ? {} : { agents }),
  };
  const target = required(
    positionals[0],
    "Target (AI-123, FM-45, INC-12, PR#450, actor key, worktree, or hc address)",
  );
  if (action === "reach") {
    const result = await agentReach(deps, target, { to: values.to });
    console.log(JSON.stringify(result, null, values.json ? undefined : 2));
    if (!result.reachable) process.exitCode = 1;
    return;
  }
  const fromFile = await textInput(values.body, values["body-file"]);
  const message = required(
    fromFile ?? (positionals.slice(1).join(" ") || undefined),
    "Message text, --body, or --body-file",
  );
  const result = await agentSend(deps, target, message, {
    to: values.to,
    force: values.force,
    fallback: !values["no-fallback"],
  });
  console.log(JSON.stringify(result, null, values.json ? undefined : 2));
  if (!result.delivered) process.exitCode = 1;
}

const SUBCOMMAND_DISPATCH: Readonly<
  Record<string, (args: string[]) => Promise<void>>
> = {
  whoami: handleWhoamiSubcommand,
  ls: handleListSubcommand,
  list: handleListSubcommand,
  discover: handleDiscoverSubcommand,
  show: handleShowSubcommand,
  inspect: handleInspectSubcommand,
  priority: handlePrioritySubcommand,
  transcript: handleTranscriptSubcommand,
  plan: handlePlanSubcommand,
  ownership: handleOwnershipSubcommand,
  orphans: handleOrphansSubcommand,
  link: handleLinkSubcommand,
  daemon: handleDaemonSubcommand,
  "identity-hook": handleIdentityHookSubcommand,
  "resume-report": handleResumeReportSubcommand,
  usage: handleUsageSubcommand,
  backfill: handleBackfillSubcommand,
  reach: (args) => handleReachOrSend("reach", args),
  send: (args) => handleReachOrSend("send", args),
};

export async function handleAgentCommand(
  action: string | undefined,
  args: string[],
): Promise<void> {
  if (
    action === undefined ||
    action === "--help" ||
    action === "-h" ||
    args.includes("--help") ||
    args.includes("-h")
  ) {
    console.log(AGENT_HELP);
    return;
  }
  const handler = SUBCOMMAND_DISPATCH[action];
  if (handler === undefined)
    throw new Error(`Unknown agent command: ${action}`);
  await handler(args);
}
