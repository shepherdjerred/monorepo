import type { DiscordUserGatewayClient } from "@shepherdjerred/discord-user-gateway";
import { gatewayDisruptionsTotal } from "@shepherdjerred/streambot/observability/metrics.ts";
import { getErrorMessage } from "@shepherdjerred/streambot/util/errors.ts";
import { logger } from "@shepherdjerred/streambot/util/logger.ts";

const log = logger.child("streamer");

/** Surface userbot gateway loss separately from the voice-connection recovery path. */
export function observeUserbotGateway(
  client: DiscordUserGatewayClient,
  owner?: { readonly onInvalidated: (listener: () => void) => () => void },
): (listener: () => void) => () => void {
  if (owner !== undefined) return owner.onInvalidated;
  client.on("shardDisconnect", (event) => {
    gatewayDisruptionsTotal.inc({ client: "userbot", kind: "disconnect" });
    log.warn("userbot gateway shard disconnected", {
      user: client.user?.username,
      code: event.code,
      reason: event.reason,
      wasClean: event.wasClean,
    });
  });
  client.on("shardReconnecting", (event) => {
    gatewayDisruptionsTotal.inc({ client: "userbot", kind: "reconnect" });
    log.warn("userbot gateway reconnecting", {
      user: client.user?.username,
      reason: event.reason,
      resuming: event.resuming,
    });
  });
  client.on("shardResume", () => {
    log.info("userbot gateway resumed", {
      user: client.user?.username,
    });
  });
  client.on("invalidated", () => {
    gatewayDisruptionsTotal.inc({ client: "userbot", kind: "invalidated" });
    log.error(
      "userbot gateway session invalidated — streaming is dead until the process restarts",
      { user: client.user?.username },
    );
  });
  client.on("error", (error) => {
    gatewayDisruptionsTotal.inc({ client: "userbot", kind: "error" });
    log.warn("userbot client error", {
      user: client.user?.username,
      error: getErrorMessage(error),
    });
  });
  return (listener) => {
    client.on("invalidated", listener);
    return () => {
      client.off("invalidated", listener);
    };
  };
}

export function destroyUserbotClient(client: DiscordUserGatewayClient): void {
  try {
    client.destroy();
  } catch (error) {
    log.warn("client destroy failed", { error: getErrorMessage(error) });
  }
}
