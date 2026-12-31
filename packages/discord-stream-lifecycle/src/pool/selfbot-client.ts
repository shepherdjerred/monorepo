import {
  DiscordGatewayCloseError,
  DiscordUserGatewayClient,
} from "@shepherdjerred/discord-user-gateway";
import type { PooledUserbot, PooledUserbotFactory } from "./pooled-userbot.ts";

/** True when Discord rejected or invalidated a userbot session (4003 / 4004). */
export function isDiscordAuthRejection(error: unknown): boolean {
  return (
    error instanceof DiscordGatewayCloseError &&
    (error.code === 4003 || error.code === 4004)
  );
}

/** Construct a synthetic Discord 4004 auth rejection error (for unit tests). */
export function createDiscordAuthRejectionError(): Error {
  return new DiscordGatewayCloseError(4004);
}

/**
 * Default `PooledUserbot` implementation backed by `@shepherdjerred/discord-user-gateway`.
 * Game drivers read the raw `client` off `userbot.client` to drive voice + streaming.
 */
export type SelfbotPooledUserbot = PooledUserbot & {
  /** Raw user gateway client — drivers use this to join voice + push frames. */
  readonly client: DiscordUserGatewayClient;
};

/** Default factory: build a pooled userbot from a token. Pass as `factory` to `UserbotPool`. */
export function createSelfbotPooledUserbotFactory(): PooledUserbotFactory<SelfbotPooledUserbot> {
  return createSelfbotPooledUserbot;
}

/** Build a single pooled userbot (without a pool around it — useful for tests). */
export function createSelfbotPooledUserbot(
  token: string,
): SelfbotPooledUserbot {
  const client = new DiscordUserGatewayClient();
  return {
    client,
    login: async () => {
      await client.login(token);
    },
    userId: () => {
      const id = client.user?.id;
      if (id === undefined) {
        throw new Error("selfbot client is not logged in yet");
      }
      return id;
    },
    guildIds: () => [...client.guildIds()],
    onInvalidated: (listener) => {
      client.on("invalidated", listener);
      return () => {
        client.off("invalidated", listener);
      };
    },
    destroy: async () => {
      client.destroy();
      await Promise.resolve();
    },
  };
}
