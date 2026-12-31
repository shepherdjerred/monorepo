import { REST, Routes } from "discord.js";
import { z } from "zod";
import {
  DiscordChannelIdSchema,
  DiscordMessageIdSchema,
  type DiscordAccountId,
} from "@scout-for-lol/data";
import configuration from "#src/configuration.ts";

let rest: REST | undefined;

type ReplyReceipt = {
  readonly nonce: string;
  readonly signal?: AbortSignal;
  readonly onAttempt: () => void;
  readonly onReceipt: (url: string) => void;
};

/** Application-role replies use the bot token over REST, without a gateway. */
export async function deliverSupportReply(
  userId: DiscordAccountId,
  content: string,
  receipt?: ReplyReceipt,
): Promise<void> {
  rest ??= new REST({ retries: 0, timeout: 5000 }).setToken(
    configuration.discordToken,
  );
  const cancellation =
    receipt?.signal === undefined ? {} : { signal: receipt.signal };
  const channel = z.object({ id: DiscordChannelIdSchema }).parse(
    await rest.post(Routes.userChannels(), {
      body: { recipient_id: userId },
      ...cancellation,
    }),
  );
  receipt?.signal?.throwIfAborted();
  receipt?.onAttempt();
  const sent = await rest.post(Routes.channelMessages(channel.id), {
    ...cancellation,
    body: {
      content,
      allowed_mentions: { parse: [] },
      ...(receipt === undefined
        ? {}
        : { nonce: receipt.nonce, enforce_nonce: true }),
    },
  });
  if (receipt !== undefined) {
    const { id } = z.object({ id: DiscordMessageIdSchema }).parse(sent);
    receipt.onReceipt(`https://discord.com/channels/@me/${channel.id}/${id}`);
  }
}
