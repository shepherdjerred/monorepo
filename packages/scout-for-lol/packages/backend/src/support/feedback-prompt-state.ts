import type { DiscordAccountId } from "@scout-for-lol/data";
import type { Db } from "#src/database/index.ts";
import { accountKeyOfDiscord } from "#src/database/identity/account.ts";

/**
 * Stop asking a person for feedback once they have sent some. The prompt
 * belongs to their account, while support knows them by Discord ID.
 */
export async function retireFeedbackPrompt(
  tx: Db,
  senderId: DiscordAccountId,
): Promise<void> {
  const accountId = await accountKeyOfDiscord(tx, senderId);
  await tx.feedbackPromptState.upsert({
    where: { discordId: accountId },
    create: { discordId: accountId, submitted: true },
    update: { submitted: true },
  });
}
