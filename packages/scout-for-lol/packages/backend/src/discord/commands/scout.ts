import {
  DiscordGuildIdSchema,
  type DiscordGuildId,
} from "@scout-for-lol/domain/identity/discord.ts";
import {
  type Interaction,
  type InteractionEditReplyOptions,
  type InteractionReplyOptions,
  MessageFlags,
} from "discord.js";
import {
  DiscordAccountIdSchema,
  type DiscordAccountId,
  EXPLORE_QUESTION_MAX_LENGTH,
  ExploreQuestionSchema,
  ExploreTurnRequestSchema,
  type ExploreAttachPoint,
} from "@scout-for-lol/data";
import {
  ensureDiscordUser,
  accountKeyOfDiscord,
} from "#src/database/identity/account.ts";
import { prisma, type ExtendedPrismaClient } from "#src/database/index.ts";
import { isExploreGuildAllowed } from "#src/explore/access.ts";
import { ExploreConversationBusyError } from "#src/explore/rate-limit.ts";
import {
  runDurableDiscordExploreTurn,
  type DiscordExploreTurnInput,
  type DiscordExploreTurnResult,
} from "#src/explore/runs/discord/turn.ts";
import { ExploreRunRateLimitedError } from "#src/explore/runs/run-manager.ts";
import {
  exploreActionRow,
  exploreAnswerChunks,
  exploreCreationConfirmRows,
  MAX_MESSAGE_ROWS,
  exploreFollowUpRow,
  NO_GENERATED_MENTIONS,
} from "#src/discord/scout/messages.ts";
import { loadClickerTranscript } from "#src/discord/scout/own-transcript.ts";
import { parseScoutFollowUpCustomId } from "#src/discord/scout/custom-id.ts";
import { exploreAnswerAttachments } from "#src/discord/scout/cards.ts";
import { scoutExploreTurnsTotal } from "#src/metrics/explore.ts";
import { discardExploreAttachment } from "#src/explore/attachments/storage.ts";
import {
  ASK_IMAGE_REFUSAL,
  acceptableAskImage,
  storeAskImage,
  type ScoutAskImage,
} from "#src/discord/scout/ask-image.ts";

export type ScoutAskInteraction = {
  guildId: Interaction["guildId"];
  user: { id: string; username: string; avatar: string | null };
  options: {
    getSubcommand: () => string;
    getString: (name: string, required: true) => string;
    getAttachment: (name: string) => ScoutAskImage | null;
  };
  deferReply: (options: { flags: MessageFlags.Ephemeral }) => Promise<unknown>;
  reply: (options: InteractionReplyOptions) => Promise<unknown>;
  editReply: (options: InteractionEditReplyOptions) => Promise<unknown>;
  followUp: (options: InteractionReplyOptions) => Promise<unknown>;
};

type ScoutCommandDependencies = {
  client: ExtendedPrismaClient;
  runTurn: (
    input: DiscordExploreTurnInput,
  ) => Promise<DiscordExploreTurnResult>;
};

const defaultDependencies: ScoutCommandDependencies = {
  client: prisma,
  runTurn: async (input) => await runDurableDiscordExploreTurn(input),
};

export async function executeScout(
  interaction: ScoutAskInteraction,
  dependencies: ScoutCommandDependencies = defaultDependencies,
): Promise<void> {
  if (interaction.options.getSubcommand() !== "ask") {
    await interaction.reply({
      content: "That Scout action is not supported.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (interaction.guildId === null) {
    await interaction.reply({
      content: "Scout Explore only works inside an enabled server.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  const guildId = DiscordGuildIdSchema.parse(interaction.guildId);
  if (!isExploreGuildAllowed(guildId)) {
    await interaction.reply({
      content: "Scout Explore is not enabled in this server.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const question = ExploreQuestionSchema.safeParse(
    interaction.options.getString("question", true),
  );
  if (!question.success) {
    await interaction.reply({
      content: `Questions must be between 1 and ${EXPLORE_QUESTION_MAX_LENGTH.toString()} characters.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const image = interaction.options.getAttachment("image");
  if (image !== null && !acceptableAskImage(image)) {
    await interaction.reply({
      content: ASK_IMAGE_REFUSAL,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const attachmentIds: string[] = [];
  if (image !== null) {
    // The key only: a refused image must not make or change an account.
    const ownerId = await accountKeyOfDiscord(
      dependencies.client,
      DiscordAccountIdSchema.parse(interaction.user.id),
    );
    const stored = await storeAskImage(dependencies.client, ownerId, image);
    if (stored.kind === "refused") {
      await interaction.editReply({ content: stored.message });
      return;
    }
    attachmentIds.push(stored.id);
  }
  await answerOnDiscord({
    interaction,
    guildId,
    question: question.data,
    conversationId: null,
    attach: { kind: "leaf" },
    attachmentIds,
    dependencies,
  });
}

/** What every Discord-originated turn needs from its interaction. */
type DiscordTurnInteraction = Pick<
  ScoutAskInteraction,
  "user" | "editReply" | "followUp"
>;

/** The asker's Scout account, made from their Discord profile if they have none. */
async function ensureAskerAccount(
  client: ExtendedPrismaClient,
  interaction: Pick<ScoutAskInteraction, "user">,
) {
  // OAuth credentials are deliberately omitted. A Discord command may refresh
  // profile display fields, but it never owns web-session tokens.
  const profile = {
    discordUsername: interaction.user.username,
    discordAvatar: interaction.user.avatar,
  };
  return await ensureDiscordUser(client, {
    discordId: DiscordAccountIdSchema.parse(interaction.user.id),
    create: profile,
    update: profile,
  });
}

/**
 * Ask Explore one question on Discord and deliver the answer privately.
 *
 * Shared by `/scout ask` (a new conversation) and the follow-up buttons under
 * an answer (the same conversation, branching from that answer), so both
 * reserve through the shared durable run manager and render the same reply.
 * The interaction must already be deferred.
 */
async function answerOnDiscord(input: {
  interaction: DiscordTurnInteraction;
  guildId: DiscordGuildId;
  question: string;
  conversationId: string | null;
  attach: ExploreAttachPoint;
  /** Images already stored for this question; a follow-up carries none. */
  attachmentIds?: readonly string[];
  dependencies: ScoutCommandDependencies;
}): Promise<void> {
  const { interaction, dependencies } = input;
  let runnerOwnsMetrics = false;
  try {
    const account = await ensureAskerAccount(dependencies.client, interaction);
    const request = ExploreTurnRequestSchema.parse({
      conversationId: input.conversationId,
      question: input.question,
      attach: input.attach,
      ...(input.attachmentIds !== undefined && input.attachmentIds.length > 0
        ? { attachmentIds: [...input.attachmentIds] }
        : {}),
    });
    runnerOwnsMetrics = true;
    const terminal = await dependencies.runTurn({
      identity: { userId: account.id, pool: "server" },
      request,
      // Discord turns always carry a guild context (global in production,
      // guild-scoped in beta), so the invoking server is the whole alias scope.
      guildIds: [input.guildId],
    });
    if (terminal.type === "error") {
      await interaction.editReply({
        content: `${terminal.message}\n\nYour question was saved in Explore, but Scout did not produce an answer.`,
        allowedMentions: NO_GENERATED_MENTIONS,
      });
      return;
    }
    await sendPrivateAnswer(
      interaction,
      terminal.conversationId,
      terminal.message,
    );
  } catch (error) {
    await failAsk(error, {
      interaction,
      client: dependencies.client,
      attachmentIds: input.attachmentIds,
      countError: !runnerOwnsMetrics,
    });
  }
}

/**
 * Finish an ask that threw: free any unsent images, then answer a refusal or
 * rethrow anything else.
 */
async function failAsk(
  error: unknown,
  context: {
    interaction: DiscordTurnInteraction;
    client: ExtendedPrismaClient;
    attachmentIds: readonly string[] | undefined;
    /** False once the runner has counted the turn itself. */
    countError: boolean;
  },
): Promise<void> {
  const refusalMessage =
    error instanceof ExploreRunRateLimitedError
      ? error.rejection.reason
      : error instanceof ExploreConversationBusyError
        ? "Scout is still answering in this conversation. Try again when it finishes."
        : null;
  if (refusalMessage === null && context.countError) {
    scoutExploreTurnsTotal.inc({ status: "error" });
  }
  try {
    await discardUnsentImages(
      context.client,
      DiscordAccountIdSchema.parse(context.interaction.user.id),
      context.attachmentIds,
    );
  } catch (cleanupError) {
    throw new AggregateError(
      [error, cleanupError],
      "Scout ask failed, and discarding its images failed too",
      { cause: cleanupError },
    );
  }
  if (refusalMessage === null) throw error;
  await context.interaction.editReply({ content: refusalMessage });
}

/**
 * Free the upload slots of images stored for a question that was not asked.
 * An image the question already took is not unsent, so it is left alone.
 */
async function discardUnsentImages(
  client: ExtendedPrismaClient,
  askerDiscordId: DiscordAccountId,
  ids: readonly string[] | undefined,
): Promise<void> {
  if (ids === undefined || ids.length === 0) return;
  const ownerId = await accountKeyOfDiscord(client, askerDiscordId);
  for (const id of ids) await discardExploreAttachment(client, ownerId, id);
}

export type ScoutFollowUpInteraction = DiscordTurnInteraction & {
  customId: string;
  guildId: Interaction["guildId"];
  deferReply: ScoutAskInteraction["deferReply"];
};

/**
 * A follow-up button under a Discord answer: ask that suggestion next.
 *
 * The text is read back from the saved answer, which also proves the clicker
 * owns the conversation — `loadClickerTranscript` is scoped to its owner.
 */
export async function executeScoutFollowUp(
  interaction: ScoutFollowUpInteraction,
  dependencies: ScoutCommandDependencies = defaultDependencies,
): Promise<void> {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const parsed = parseScoutFollowUpCustomId(interaction.customId);
  if (parsed === undefined) {
    await interaction.editReply({
      content: "That Scout action is no longer valid.",
    });
    return;
  }
  if (interaction.guildId === null) {
    await interaction.editReply({
      content: "Scout Explore only works inside an enabled server.",
    });
    return;
  }
  const guildId = DiscordGuildIdSchema.parse(interaction.guildId);
  if (!isExploreGuildAllowed(guildId)) {
    await interaction.editReply({
      content: "Scout Explore is not enabled in this server.",
    });
    return;
  }
  const transcript = await loadClickerTranscript(
    dependencies.client,
    interaction,
    parsed,
  );
  const answer = transcript?.messages.at(-1);
  const question =
    answer?.id === parsed.assistantMessageId && answer.role === "assistant"
      ? answer.followUps[parsed.index]
      : undefined;
  if (question === undefined) {
    await interaction.editReply({
      content: "That saved Scout answer could not be found for your account.",
    });
    return;
  }
  await answerOnDiscord({
    interaction,
    guildId,
    question,
    conversationId: parsed.conversationId,
    attach: { kind: "message", messageId: parsed.assistantMessageId },
    dependencies,
  });
}

async function sendPrivateAnswer(
  interaction: DiscordTurnInteraction,
  conversationId: string,
  answer: Extract<DiscordExploreTurnResult, { type: "final" }>["message"],
): Promise<void> {
  const chunks = exploreAnswerChunks(answer);
  const first = chunks[0];
  if (first === undefined) {
    throw new Error("Saved Explore answer had no Discord content.");
  }
  const visualization = exploreAnswerAttachments(answer);
  const followUps = exploreFollowUpRow({ conversationId, answer });
  const [firstConfirmations, ...moreConfirmations] =
    exploreCreationConfirmRows(answer);
  await interaction.editReply({
    content: first,
    components: [
      ...(firstConfirmations === undefined ? [] : [firstConfirmations]),
      exploreActionRow({
        conversationId,
        assistantMessageId: answer.id,
        posted: false,
      }),
      ...(followUps === null ? [] : [followUps]),
    ],
    allowedMentions: NO_GENERATED_MENTIONS,
    ...visualization,
  });
  for (const content of chunks.slice(1)) {
    await interaction.followUp({
      content,
      flags: MessageFlags.Ephemeral,
      allowedMentions: NO_GENERATED_MENTIONS,
    });
  }
  for (
    let start = 0;
    start < moreConfirmations.length;
    start += MAX_MESSAGE_ROWS
  ) {
    await interaction.followUp({
      content: "More confirmations from this answer:",
      components: moreConfirmations.slice(start, start + MAX_MESSAGE_ROWS),
      flags: MessageFlags.Ephemeral,
      allowedMentions: NO_GENERATED_MENTIONS,
    });
  }
}
