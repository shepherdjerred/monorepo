import type { DiscordGuildId } from "@scout-for-lol/domain/identity/discord.ts";
import * as Sentry from "@sentry/bun";
import {
  EXPLORE_ANSWER_MAX_LENGTH,
  EXPLORE_INTERRUPTED_CAVEAT,
  EXPLORE_STOPPED_CAVEAT,
  type ExploreGeneration,
  type ExploreMessage,
  type ExploreTraceEntry,
} from "@scout-for-lol/data";
import type { ExtendedPrismaClient } from "#src/database/index.ts";
import {
  rollbackGeneratedTitle,
  type GeneratedTitleRollback,
} from "#src/explore/generated-title.ts";
import { appendExploreAnswer } from "#src/explore/store.ts";
import {
  discardExploreAnswer,
  replaceExploreAnswer,
} from "#src/explore/replace-answer.ts";
import { finalizeExploreTrace } from "#src/explore/trace.ts";
import { createLogger } from "#src/logger.ts";
import { truncateGraphemes } from "@shepherdjerred/text";

const logger = createLogger("explore-partial-answer");

/** Save the useful prefix of an interrupted run, if it produced one. */
export async function persistPartialAnswer(
  client: ExtendedPrismaClient,
  input: {
    stopped: boolean;
    /** Which model wrote the prefix, and at what effort. */
    generation?: ExploreGeneration | undefined;
    conversationId: string;
    parentMessageId: string;
    expectedCurrentLeafId: string | null;
    text: string;
    trace: ExploreTraceEntry[];
    /** Same per-turn guild context the full answer records. */
    guildIds: readonly DiscordGuildId[];
    existingMessageId: string | null;
  },
): Promise<ExploreMessage | null> {
  const trimmed = input.text.trim();
  if (trimmed.length === 0) {
    if (input.existingMessageId !== null) {
      await discardExploreAnswer(client, {
        conversationId: input.conversationId,
        messageId: input.existingMessageId,
        expectedCurrentLeafId: input.expectedCurrentLeafId,
      });
    }
    return null;
  }
  const answer = {
    answer: clampAnswer(trimmed),
    spokenAnswer: null,
    title: null,
    queryText: null,
    includeVisualization: false,
    matchCards: [],
    loadoutCards: [],
    caveats: [
      input.stopped ? EXPLORE_STOPPED_CAVEAT : EXPLORE_INTERRUPTED_CAVEAT,
    ],
    followUps: [],
    coachOptions: null,
  };
  if (input.existingMessageId !== null) {
    return await replaceExploreAnswer(client, {
      conversationId: input.conversationId,
      messageId: input.existingMessageId,
      answer,
      trace: finalizeExploreTrace(input.trace),
    });
  }
  return await appendExploreAnswer(client, {
    guildIds: input.guildIds,
    conversationId: input.conversationId,
    parentMessageId: input.parentMessageId,
    answer,
    ...(input.generation === undefined ? {} : { generation: input.generation }),
    preview: null,
    visualization: null,
    trace: finalizeExploreTrace(input.trace),
    expectedCurrentLeafId: input.expectedCurrentLeafId,
  });
}

export function clampAnswer(text: string): string {
  return truncateGraphemes(text.trim(), EXPLORE_ANSWER_MAX_LENGTH);
}

/**
 * Save the useful prefix of an unfinished answer, rolling back a generated
 * title when nothing was worth keeping. A salvage failure is logged and
 * reported, never thrown: the turn has already failed, and the caller still
 * owes the client a terminal event.
 */
export async function salvagePartialAnswer(input: {
  client: ExtendedPrismaClient;
  started: {
    conversationId: string;
    messageId: ExploreMessage["id"];
    expectedCurrentLeafId: string | null;
  };
  /** The answer's provenance, from `turnProvenance`. */
  generation: ExploreGeneration | undefined;
  guildIds: readonly DiscordGuildId[];
  stopped: boolean;
  text: string;
  trace: ExploreTraceEntry[];
  existingMessageId: string | null;
  generatedTitleRollback: GeneratedTitleRollback | null;
}): Promise<ExploreMessage | null> {
  try {
    const salvaged = await persistPartialAnswer(input.client, {
      generation: input.generation,
      guildIds: input.guildIds,
      stopped: input.stopped,
      conversationId: input.started.conversationId,
      parentMessageId: input.started.messageId,
      expectedCurrentLeafId: input.started.expectedCurrentLeafId,
      text: input.text,
      trace: input.trace,
      existingMessageId: input.existingMessageId,
    });
    if (salvaged === null && input.generatedTitleRollback !== null) {
      await rollbackGeneratedTitle(input.client, {
        conversationId: input.started.conversationId,
        ...input.generatedTitleRollback,
      });
    }
    return salvaged;
  } catch (salvageError) {
    logger.error(
      "Failed to salvage a stopped explore turn",
      salvageError instanceof Error
        ? salvageError.message
        : String(salvageError),
    );
    Sentry.captureException(salvageError, {
      tags: { source: "explore-salvage" },
    });
    return null;
  }
}
