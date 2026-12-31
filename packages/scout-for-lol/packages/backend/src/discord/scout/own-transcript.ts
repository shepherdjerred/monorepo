import { DiscordAccountIdSchema } from "@scout-for-lol/data";
import type { ExtendedPrismaClient } from "#src/database/index.ts";
import { loadExploreTranscript } from "#src/explore/store.ts";
import { findUserByDiscordId } from "#src/database/identity/account.ts";

/**
 * The saved conversation up to one answer, for whoever clicked its button.
 * Null when they have no account or the conversation is not theirs.
 */
export async function loadClickerTranscript(
  client: ExtendedPrismaClient,
  interaction: { readonly user: { readonly id: string } },
  answer: {
    readonly conversationId: string;
    readonly assistantMessageId: string;
  },
) {
  const account = await findUserByDiscordId(
    client,
    DiscordAccountIdSchema.parse(interaction.user.id),
  );
  if (account === null) return null;
  return await loadExploreTranscript(
    client,
    answer.conversationId,
    account.id,
    answer.assistantMessageId,
  );
}
