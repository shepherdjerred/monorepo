import type { DiscordGuildId } from "@scout-for-lol/domain/identity/discord.ts";
import {
  DiscordAccountIdSchema,
  ExploreTurnRequestSchema,
  type DiscordAccountId,
  type ExploreMessage,
} from "@scout-for-lol/data";
import { prisma } from "#src/database/index.ts";
import { awaitExploreRunResult } from "#src/explore/runs/await-outcome.ts";
import { exploreRunManager } from "#src/explore/runs/run-manager.ts";
import {
  offerVoiceConfirmations,
  UNDELIVERED_CONFIRMATION_NOTE,
  type DeliverVoiceConfirmations,
} from "#src/voice-assistant/confirmations.ts";

export type VoiceExploreCompletion =
  | { outcome: "succeeded"; answer: ExploreMessage; spokenContent: string }
  | { outcome: "failed" | "stopped" | "interrupted"; answer: null };

export type StartedVoiceExplore = {
  runId?: string;
  conversationId: string;
  completion: Promise<VoiceExploreCompletion>;
};

async function completedVoiceExplore(input: {
  runId: string;
  conversationId: string;
  userId: DiscordAccountId;
  guildId: DiscordGuildId;
  deliverConfirmations: DeliverVoiceConfirmations | undefined;
}): Promise<VoiceExploreCompletion> {
  const awaited = await awaitExploreRunResult({
    runId: input.runId,
    conversationId: input.conversationId,
    userId: input.userId,
  });
  if (awaited.aborted) {
    throw new Error("Voice Explore run wait was aborted unexpectedly");
  }
  if (awaited.outcome !== "succeeded") {
    return { outcome: awaited.outcome, answer: null };
  }
  if (awaited.result === null) {
    throw new Error("Succeeded Voice Explore run has no saved answer");
  }
  if (awaited.result.spokenContent === null) {
    throw new Error("Succeeded Voice Explore run has no spoken answer");
  }
  // A spoken answer has nowhere to show a confirmation card, so the speaker
  // gets its Confirm button by DM.
  const delivery = await offerVoiceConfirmations({
    deliver: input.deliverConfirmations,
    userId: input.userId,
    answer: awaited.result.answer,
    guildId: input.guildId,
  });
  return {
    outcome: awaited.outcome,
    answer: awaited.result.answer,
    spokenContent:
      delivery === "not_sent"
        ? `${awaited.result.spokenContent} ${UNDELIVERED_CONFIRMATION_NOTE}`
        : awaited.result.spokenContent,
  };
}

export async function startVoiceExplore(input: {
  userId: string;
  guildId: DiscordGuildId;
  question: string;
  conversationId: string | null;
  username: string;
  avatar: string | null;
  /** Sends the speaker any Confirm buttons the answer prepared. */
  deliverConfirmations?: DeliverVoiceConfirmations | undefined;
}): Promise<StartedVoiceExplore> {
  const userId = DiscordAccountIdSchema.parse(input.userId);
  await prisma.user.upsert({
    where: { discordId: userId },
    create: {
      discordId: userId,
      discordUsername: input.username,
      discordAvatar: input.avatar,
    },
    update: {
      discordUsername: input.username,
      discordAvatar: input.avatar,
    },
  });
  const run = await exploreRunManager.start(
    { userId },
    ExploreTurnRequestSchema.parse({
      conversationId: input.conversationId,
      question: input.question,
      attach: { kind: "leaf" },
    }),
    [input.guildId],
    { surface: "voice" },
  );
  return {
    runId: run.runId,
    conversationId: run.conversationId,
    completion: completedVoiceExplore({
      runId: run.runId,
      conversationId: run.conversationId,
      userId,
      guildId: input.guildId,
      deliverConfirmations: input.deliverConfirmations,
    }),
  };
}
