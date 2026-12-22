import type { DiscordGuildId } from "@scout-for-lol/domain/identity/discord.ts";
import * as Sentry from "@sentry/bun";
import {
  ExploreRunPreviewEventSchema,
  ExploreRunSnapshotEventSchema,
  type CoachGameContext,
  type ExploreActiveRun,
  type ExploreConversationOrigin,
  type ExploreMessage,
  type ExploreRunOutcome,
  type ExploreStreamEvent,
  type ExploreTurnRequest,
  type DiscordChannelId,
} from "@scout-for-lol/data";
import type { ExtendedPrismaClient } from "#src/database/index.ts";
import type {
  ExploreRateLimitIdentity,
  ExploreRateLimitTicket,
} from "#src/explore/rate-limit.ts";
import type { ExploreSurface } from "#src/explore/surface.ts";
import {
  ExploreInvalidTurnError,
  resolveRegenerateTarget,
  startExploreTurn,
  type ExploreTurnStoreClient,
} from "#src/explore/store.ts";
import { runPersistedExploreTurn } from "#src/explore/runs/run-turn.ts";
import { claimExploreAttachments } from "#src/explore/attachments/storage.ts";
import { createLogger } from "#src/logger.ts";
import type {
  ActiveRun,
  ExploreAgentRunner,
  StartedTurn,
  TerminalRun,
} from "#src/explore/runs/run-manager-types.ts";
import { broadcastExploreEvent } from "#src/explore/runs/run-events.ts";

/** Recovery reuses durable admission; it never reserves another question. */
export function createRecoveredExploreTicket(
  runId: string,
): ExploreRateLimitTicket {
  return {
    durable: true,
    allowed: true,
    runId,
    claimConversation: () => true,
    commit: () => {
      // The persisted run already owns its reservation.
    },
    finish: () => {
      // The persisted run already owns its reservation.
    },
  };
}

export function recordTerminalExploreOutcome(
  terminalRuns: Map<string, TerminalRun>,
  run: ActiveRun,
  outcome: ExploreRunOutcome,
  ttlMs: number,
): void {
  const completedAt = Date.now();
  for (const [runId, terminal] of terminalRuns) {
    if (completedAt - terminal.completedAt > ttlMs) terminalRuns.delete(runId);
  }
  terminalRuns.set(run.summary.runId, {
    userId: run.identity.userId,
    outcome,
    completedAt,
  });
}

export function settleActiveExploreRun(
  run: ActiveRun,
  outcome: ExploreRunOutcome,
): void {
  run.ticket.finish();
  broadcastExploreEvent(run, { type: "done", outcome });
  run.subscribers.clear();
  run.resolveSettled(null);
}

const logger = createLogger("explore-run-manager");

export async function resolveTurnTarget(input: {
  client: ExploreTurnStoreClient;
  request: ExploreTurnRequest;
  identity: ExploreRateLimitIdentity;
  newId: string;
  origin: ExploreConversationOrigin;
}): Promise<StartedTurn> {
  if (input.request.question === null) {
    if (
      input.request.conversationId === null ||
      input.request.attach.kind !== "message"
    ) {
      throw new ExploreInvalidTurnError(
        "Answering again needs an existing question.",
      );
    }
    return await resolveRegenerateTarget(input.client, {
      conversationId: input.request.conversationId,
      userId: input.identity.userId,
      parentMessageId: input.request.attach.messageId,
    });
  }
  const started = await startExploreTurn(input.client, {
    conversationId: input.request.conversationId,
    newId: input.newId,
    userId: input.identity.userId,
    question: input.request.question,
    attach: input.request.attach,
    origin: input.origin,
  });
  // On the durable path this runs in the transaction that wrote the
  // question, so a refused claim leaves no question behind.
  const claimed = await claimExploreAttachments(input.client, {
    ids: input.request.attachmentIds ?? [],
    ownerId: input.identity.userId,
    questionId: started.messageId,
  });
  if (!claimed) {
    throw new ExploreInvalidTurnError(
      "An attached image is no longer available. Attach it again.",
    );
  }
  return { ...started, question: input.request.question };
}

export function createDeferred(): {
  promise: Promise<null>;
  resolve: (value: null) => void;
} {
  const deferred = Promise.withResolvers<null>();
  return { promise: deferred.promise, resolve: deferred.resolve };
}

/**
 * One place that decides what a fresh in-memory run starts out holding.
 *
 * Both the ordinary start path and Temporal rehydration build an `ActiveRun`,
 * and they had drifted into two copies of the same literal — so every field
 * added to the live-run state had to be remembered twice, and forgetting one
 * would leave rehydrated runs silently missing it.
 */
export function createActiveExploreRun(input: {
  summary: ExploreActiveRun;
  identity: ExploreRateLimitIdentity;
  guildIds: DiscordGuildId[];
  ticket: ExploreRateLimitTicket;
  started: StartedTurn;
  history: ExploreMessage[];
  surface: ExploreSurface;
  originChannelId: DiscordChannelId | null;
  coach: CoachGameContext | null;
  browserTimezone?: string | null;
}): ActiveRun {
  const deferred = createDeferred();
  return {
    summary: input.summary,
    identity: input.identity,
    guildIds: input.guildIds,
    ticket: input.ticket,
    started: input.started,
    history: input.history,
    surface: input.surface,
    originChannelId: input.originChannelId,
    coach: input.coach,
    browserTimezone: input.browserTimezone ?? null,
    abortController: new AbortController(),
    subscribers: new Set(),
    answer: "",
    answerCapped: false,
    activity: "Thinking…",
    trace: [],
    preview: null,
    termination: null,
    settled: deferred.promise,
    resolveSettled: deferred.resolve,
  };
}

/**
 * Everything an attaching observer is sent, in order.
 *
 * The result travels as its own `run_preview` event rather than as a field on
 * the snapshot, and that is a compatibility requirement rather than a
 * preference: every bundle already open in a browser parses the snapshot
 * strictly, so an added key makes the snapshot itself unparseable there. The
 * reader calls that a corrupted stream, reconnects, and receives the same
 * rejected snapshot for the rest of the turn.
 */
export function attachEvents(run: ActiveRun): ExploreStreamEvent[] {
  const snapshot = ExploreRunSnapshotEventSchema.parse({
    type: "snapshot",
    ...run.summary,
    answer: run.answer.length === 0 ? null : run.answer,
    activity: run.activity,
    trace: run.trace,
  });
  if (run.preview === null) {
    return [snapshot];
  }
  return [
    snapshot,
    ExploreRunPreviewEventSchema.parse({
      type: "run_preview",
      preview: run.preview,
    }),
  ];
}

export async function executeActiveExploreRun(input: {
  run: ActiveRun;
  client: ExtendedPrismaClient;
  runAgent: ExploreAgentRunner;
  timeoutMs: number;
  record: (event: ExploreStreamEvent) => void;
}): Promise<ExploreRunOutcome> {
  try {
    const result = await runPersistedExploreTurn(
      {
        ticket: input.run.ticket,
        identity: input.run.identity,
        guildIds: input.run.guildIds,
        surface: input.run.surface,
        started: input.run.started,
        history: input.run.history,
        ...(input.run.originChannelId === null
          ? {}
          : { originChannelId: input.run.originChannelId }),
        coach: input.run.coach,
        browserTimezone: input.run.browserTimezone,
        abortSignal: input.run.abortController.signal,
        abortOutcome: () =>
          input.run.termination === "stop" || input.run.termination === "delete"
            ? "stopped"
            : "interrupted",
        emit: async (event) => {
          input.record(event);
          if (event.type === "final") {
            await input.client.scoutInteractiveRun.updateMany({
              where: { id: input.run.summary.runId },
              data: {
                partialOutput:
                  input.run.answer.length === 0 ? null : input.run.answer,
                trace: JSON.stringify(input.run.trace),
                resultMessageId: event.message.id,
              },
            });
          }
        },
      },
      {
        client: input.client,
        executeAgent: input.runAgent,
        now: Date.now,
        timeoutMs: input.timeoutMs,
      },
    );
    return result.outcome;
  } catch (error) {
    logger.error(
      "Shared Explore turn runner escaped unexpectedly",
      error instanceof Error ? error.message : String(error),
    );
    Sentry.captureException(error, {
      tags: { source: "explore-background-run-manager" },
    });
    return "failed";
  }
}
