import type { ExploreQuestionImage } from "#src/explore/analysis/agent-types.ts";
import type { DiscordGuildId } from "@scout-for-lol/domain/identity/discord.ts";
import { z } from "zod";
import type {
  DiscordAccountId,
  ScoutUserId,
  DiscordChannelId,
  ExploreAnswer,
  ExploreMatchCard,
  ExploreLoadoutCard,
  ExploreMessage,
  ExploreStreamEvent,
  CoachGameContext,
  ExploreTraceEntry,
  ReportAiPreviewSummary,
  VisualizationSnapshot,
} from "@scout-for-lol/data";
import {
  buildMessages,
  type ExploreModelMessage,
  type streamExploreAgent,
} from "#src/explore/agent.ts";
import {
  finalizeExploreTrace,
  recordExploreTraceEvent,
} from "#src/explore/trace.ts";
import { describeThrown } from "#src/explore/replay/describe-thrown.ts";
import { loadCreationIntentStates } from "#src/explore/creation/intent-replay.ts";
import { prisma } from "#src/database/index.ts";
import type { ExploreSurface } from "#src/explore/surface.ts";
import type { ExploreCapabilitySet } from "#src/explore/replay/profiles.ts";
import type { ToolPayloadCapture } from "#src/explore/inspection/tool-payloads.ts";

export type ReplayToolPayload = Parameters<ToolPayloadCapture>[0];

/**
 * Running one replay case against the real Explore agent.
 *
 * Deliberately calls `streamExploreAgent` rather than the persisted turn above
 * it. `run-turn.ts` appends the answer to the conversation and moves its leaf;
 * replaying through it would write into the very conversation being replayed,
 * so turn N's "original history" would start containing replayed answers and
 * the corpus would rot a little with every run. Tool evidence goes to the
 * private bundle; spend, sandbox leases and permitted drafts still write to
 * the disposable snapshot, which must be restored between sweeps.
 */

export type ReplayCaseInput = {
  readonly caseId: string;
  readonly kind: "chip" | "conversation";
  readonly conversationId: string;
  readonly question: string;
  /**
   * The ORIGINAL prior turns, verbatim.
   *
   * Pinned history is the whole point: each turn is answered against what the
   * real user actually saw, so a difference is attributable to that turn
   * rather than to a divergence three turns earlier.
   */
  readonly history: readonly ExploreMessage[];
  /** The asker's account, and who they are on Discord. */
  readonly ownerId: ScoutUserId;
  readonly requesterId: DiscordAccountId;
  readonly guildIds: readonly DiscordGuildId[];
  readonly surface: ExploreSurface;
  readonly originChannelId: DiscordChannelId | null;
  /** Images attached to this question; scenario fixtures only. */
  readonly images?: readonly ExploreQuestionImage[];
  /**
   * The game context the coach policy let through for this turn, as the
   * server's gate projected it; scenario fixtures only. Never raw client
   * input: the caller runs `projectGameContext` first.
   */
  readonly coach?: CoachGameContext | null;
};

export type ReplayObservation = {
  readonly payloads: readonly ReplayToolPayload[];
  readonly caseId: string;
  readonly status: "ok" | "error" | "timeout";
  readonly durationMs: number;
  readonly answer: ExploreAnswer | null;
  readonly preview: ReportAiPreviewSummary | null;
  readonly visualization: VisualizationSnapshot | null;
  readonly matchCards: readonly ExploreMatchCard[];
  readonly loadoutCards: readonly ExploreLoadoutCard[];
  /** Folded through the same helper the product uses, so it diffs against stored traces. */
  readonly trace: readonly ExploreTraceEntry[];
  /** Exactly what the model was given, not a reconstruction of it. */
  readonly modelMessages: readonly ExploreModelMessage[];
  /** What the turn actually resolved, for the profile assertion. */
  readonly capabilities: ExploreCapabilitySet;
  readonly error: string | null;
};

export type ReplayRunnerDependencies = {
  readonly executeAgent: typeof streamExploreAgent;
  /**
   * The capabilities this turn will resolve.
   *
   * Re-resolved through the *same* functions the agent calls rather than
   * reimplemented, and deterministic here because the harness pins flags
   * statically. It is a second call, not a second rule.
   */
  readonly resolveCapabilities: (input: {
    readonly guildIds: readonly DiscordGuildId[];
    readonly surface: ExploreSurface;
  }) => Promise<ExploreCapabilitySet>;
  readonly now: () => number;
  readonly timeoutMs: number;
  readonly newRunId: () => string;
};

function agentParams(
  input: ReplayCaseInput,
  runId: string,
  abortSignal: AbortSignal,
  emit: (event: ExploreStreamEvent) => void,
): Parameters<typeof streamExploreAgent>[0] {
  return {
    runId,
    conversationId: input.conversationId,
    subject: { kind: "discord_user", id: input.requesterId },
    question: input.question,
    ...(input.images === undefined ? {} : { images: [...input.images] }),
    ...(input.coach === undefined ? {} : { coach: input.coach }),
    history: [...input.history],
    guildIds: [...input.guildIds],
    ownerId: input.ownerId,
    requesterId: input.requesterId,
    // Cases are captured from servers and answered as someone in one.
    pool: "server",
    ownAccounts: [],
    originChannelId: input.originChannelId,
    surface: input.surface,
    abortSignal,
    emit,
  };
}

/**
 * What was thrown, in a form a bundle can be diagnosed from.
 *
 * `String(error)` renders a plain object as "[object Object]", and that is
 * exactly what a sweep recorded for fifty errored turns — the evidence said a
 * turn failed and nothing about why, which is the one thing a bundle exists to
 * preserve. The AI SDK throws structured errors that are not `Error`
 * instances, so the non-Error path is the common one here, not the edge.
 */

/**
 * What the last successful query actually returned.
 *
 * Not from `result.preview`: the agent returns that only when the answer
 * includes a visualization (`agent.ts:191`), so for every answer that queried
 * and drew no chart the row count was recorded as null. In one 233-case sweep
 * 124 cases ran a query and 19 kept their counts — and a judge reading the
 * bundle then called 127 well-grounded answers unsupported, because the
 * evidence said no rows came back.
 *
 * The trace has always carried it. A successful `run_report_query` entry
 * records `rowsReturned` and `rowsScanned` in its execution details, which is
 * the same number the preview would have held, without depending on what the
 * answer chose to render.
 */
const QueryExecutionDetailsSchema = z.looseObject({
  kind: z.literal("execution"),
  rowsReturned: z.number(),
  rowsScanned: z.number().optional(),
});

export function queryFactsFromTrace(trace: readonly ExploreTraceEntry[]): {
  readonly rowsReturned: number | null;
  readonly rowsScanned: number | null;
} {
  const executions = trace.filter(
    (entry) =>
      entry.toolName === "run_report_query" && entry.status === "succeeded",
  );
  for (const entry of executions.toReversed()) {
    const parsed = QueryExecutionDetailsSchema.safeParse(entry.details);
    if (parsed.success) {
      return {
        rowsReturned: parsed.data.rowsReturned,
        rowsScanned: parsed.data.rowsScanned ?? null,
      };
    }
  }
  return { rowsReturned: null, rowsScanned: null };
}

export async function runReplayCase(
  input: ReplayCaseInput,
  dependencies: ReplayRunnerDependencies,
): Promise<ReplayObservation> {
  const startedAt = dependencies.now();
  const capabilities = await dependencies.resolveCapabilities({
    guildIds: input.guildIds,
    surface: input.surface,
  });

  const trace: ExploreTraceEntry[] = [];
  const payloads: ReplayToolPayload[] = [];
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, dependencies.timeoutMs);
  const runId = dependencies.newRunId();
  const params = agentParams(input, runId, controller.signal, (event) => {
    recordExploreTraceEvent(trace, event);
  });
  params.captureToolPayload = (payload) => {
    payloads.push(payload);
    return Promise.resolve();
  };

  // Recorded before the call so a turn that throws still shows what it was
  // asked. A failed case with no visible prompt is the least useful row in a
  // bundle. The card states are read inside the try: a failed read is that
  // case's error, not the end of the sweep.
  let modelMessages = buildMessages(params);

  try {
    modelMessages = buildMessages(
      params,
      await loadCreationIntentStates(
        prisma,
        params.history,
        new Date(),
        params.guildIds,
      ),
    );
    const result = await dependencies.executeAgent(params);
    return {
      caseId: input.caseId,
      status: "ok",
      durationMs: dependencies.now() - startedAt,
      answer: result.answer,
      preview: result.preview,
      visualization: result.visualization,
      matchCards: result.matchCards,
      loadoutCards: result.loadoutCards,
      // A tool call with no terminal part means the step never finished;
      // leaving it "running" in a bundle would read as a tool that is still
      // going, hours after the run ended.
      trace: finalizeExploreTrace(trace),
      payloads,
      modelMessages,
      capabilities,
      error: null,
    };
  } catch (error) {
    // A timeout and a failure read very differently in a summary: one says the
    // question was too slow, the other that the turn broke. The abort signal
    // is the only thing that can tell them apart after the fact.
    const status = controller.signal.aborted ? "timeout" : "error";
    return {
      caseId: input.caseId,
      status,
      durationMs: dependencies.now() - startedAt,
      answer: null,
      preview: null,
      visualization: null,
      matchCards: [],
      loadoutCards: [],
      trace: finalizeExploreTrace(trace),
      payloads,
      modelMessages,
      capabilities,
      error: describeThrown(error),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Run cases with bounded concurrency, preserving input order in the output.
 *
 * Order is not cosmetic: a bundle whose case order depended on which turns
 * happened to finish first could not be diffed against another run of the same
 * corpus without sorting it first.
 */
export async function runReplayCases(
  cases: readonly ReplayCaseInput[],
  dependencies: ReplayRunnerDependencies,
  options: {
    readonly concurrency: number;
    readonly onComplete?: (observation: ReplayObservation) => Promise<void>;
  },
): Promise<readonly ReplayObservation[]> {
  const results: (ReplayObservation | undefined)[] = Array.from({
    length: cases.length,
  });
  let next = 0;

  async function worker(): Promise<void> {
    for (;;) {
      const index = next;
      next += 1;
      const entry = cases[index];
      if (entry === undefined) return;
      const observation = await runReplayCase(entry, dependencies);
      results[index] = observation;
      // Awaited rather than fired off: this is what appends the resume index,
      // and a run killed between the model call and the append must re-run the
      // case rather than skip it.
      await options.onComplete?.(observation);
    }
  }

  const workerCount = Math.max(1, Math.min(options.concurrency, cases.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  return results.map((observation, index) => {
    if (observation === undefined) {
      throw new Error(
        `Replay case at index ${index.toString()} produced no observation.`,
      );
    }
    return observation;
  });
}
