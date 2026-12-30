import type { IpcMessage } from "#lib/discord/ipc.ts";
import type { ToolkitDiscordUserClient } from "#lib/discord/user-client.ts";

export function isDeferredReply(message: IpcMessage): boolean {
  return message.content.length === 0 && message.embeds.length === 0;
}

export function createUserMessageUpdateWatcher(
  user: ToolkitDiscordUserClient,
): {
  waitFor: (
    reply: IpcMessage,
    timeoutMilliseconds: number,
  ) => Promise<IpcMessage>;
  close: () => void;
} {
  const updatedMessages = new Map<string, IpcMessage>();
  let activeWait: {
    replyId: string;
    finish: (message: IpcMessage) => void;
  } | null = null;
  const listener = (mapped: IpcMessage): void => {
    updatedMessages.set(mapped.id, mapped);
    if (activeWait?.replyId === mapped.id) {
      activeWait.finish(mapped);
    }
  };
  user.on("messageUpdate", listener);
  return {
    waitFor: (reply, timeoutMilliseconds) => {
      const existing = updatedMessages.get(reply.id);
      if (existing !== undefined) {
        return Promise.resolve(existing);
      }
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          activeWait = null;
          resolve(reply);
        }, timeoutMilliseconds);
        activeWait = {
          replyId: reply.id,
          finish: (message) => {
            clearTimeout(timer);
            activeWait = null;
            resolve(message);
          },
        };
      });
    },
    close: () => {
      user.off("messageUpdate", listener);
    },
  };
}
