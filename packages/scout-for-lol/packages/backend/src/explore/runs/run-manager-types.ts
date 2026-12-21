import type { DiscordGuildId } from "@scout-for-lol/domain/identity/discord.ts";
import type {
  CoachGameContext,
  DiscordAccountId,
  DiscordChannelId,
  ExploreActiveRun,
  ExploreMessage,
  ExploreStreamEvent,
  ExploreTraceEntry,
  ReportAiPreviewSummary,
} from "@scout-for-lol/data";
import type { CoachTurnRecord } from "#src/coach/audit.ts";
import type { ExtendedPrismaClient } from "#src/database/index.ts";
import type { startReservedDurableExploreRun } from "#src/explore/runs/durable-runs.ts";
import type { ExploreSurface } from "#src/explore/surface.ts";
import type { ExploreAgentParams } from "#src/explore/analysis/agent-types.ts";
import type { ExploreAgentResult } from "#src/explore/agent.ts";
import type {
  ExploreRateLimitIdentity,
  ExploreRateLimitTicket,
} from "#src/explore/rate-limit.ts";

export type RunTermination = "stop" | "delete" | "shutdown" | null;
export type Subscriber = (event: ExploreStreamEvent) => void;
export type ExploreAgentRunner = (
  params: ExploreAgentParams,
) => Promise<ExploreAgentResult>;

export type StartedTurn = {
  model?: string | undefined;
  conversationId: string;
  title: string;
  messageId: ExploreMessage["id"];
  question: string;
  expectedCurrentLeafId: string | null;
  previousCurrentLeafId: string | null;
  createdConversation: boolean;
  createdQuestion: boolean;
};

/**
 * The live progress a durable observer needs to reconstruct a run.
 *
 * Mirrored onto the run row by the Temporal Activity's heartbeat, because a
 * client's SSE request does not necessarily reach the process that owns the
 * run. Anything missing from this shape is something that observer has to
 * invent — which is what used to make the same run show a real status line on
 * one path and a fabricated "Thinking…" on the other.
 */
export type ExploreRunProgress = {
  answer: string;
  trace: ExploreTraceEntry[];
  activity: string | null;
  preview: ReportAiPreviewSummary | null;
};

export type ActiveRun = {
  summary: ExploreActiveRun;
  identity: ExploreRateLimitIdentity;
  guildIds: DiscordGuildId[];
  surface: ExploreSurface;
  originChannelId: DiscordChannelId | null;
  /** The projected game context this turn may answer from, if any. */
  coach: CoachGameContext | null;
  /** Optional browser IANA timezone from the web client. */
  browserTimezone: string | null;
  ticket: ExploreRateLimitTicket;
  started: StartedTurn;
  history: ExploreMessage[];
  abortController: AbortController;
  subscribers: Set<Subscriber>;
  answer: string;
  /**
   * Set once an `answer_delta` was cut at the answer cap. The cut may drop a
   * whole grapheme, so no later delta may append past it.
   */
  answerCapped: boolean;
  activity: string | null;
  trace: ExploreTraceEntry[];
  /**
   * The latest query result this turn produced, retained purely so a
   * reconnect snapshot can carry it. Last write wins, matching the agent's
   * own `lastPreview`, so a reconnecting reader never sees an earlier
   * query's table beside a later query's answer.
   */
  preview: ReportAiPreviewSummary | null;
  termination: RunTermination;
  settled: Promise<null>;
  resolveSettled: (value: null) => void;
};

export type TerminalRun = {
  userId: DiscordAccountId;
  outcome: "succeeded" | "stopped" | "interrupted" | "failed";
  completedAt: number;
};

export type ExploreRunManagerDependencies = {
  client?: ExtendedPrismaClient;
  runAgent?: ExploreAgentRunner;
  timeoutMs?: number;
  inlineExecutionForTests?: boolean;
  startDurableRun?: typeof startReservedDurableExploreRun;
};

export type ExploreStartContext = {
  surface: ExploreSurface;
  originChannelId?: DiscordChannelId | undefined;
  /**
   * A coach turn's audit record. Its projected context reaches the agent,
   * and its row is written in the transaction that reserves the run.
   */
  coach?: CoachTurnRecord | undefined;
};

export type RehydrateTemporalRunInput = {
  summary: ExploreActiveRun;
  identity: ExploreRateLimitIdentity;
  guildIds: DiscordGuildId[];
  started: StartedTurn;
  surface: ExploreSurface;
  originChannelId: DiscordChannelId | null;
  coach: CoachGameContext | null;
  browserTimezone?: string | null;
};
