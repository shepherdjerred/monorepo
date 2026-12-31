import { isDeferredReply } from "#lib/discord/deferred-reply.ts";
import { messageMatches } from "#lib/discord/message-match.ts";
import type { DirectSlashResponse, IpcMessage } from "#lib/discord/ipc.ts";
import { ToolkitDiscordUserClient } from "#lib/discord/user-client.ts";
import { isGuildTextChannelType } from "@shepherdjerred/discord-user-gateway/permissions";

export type DirectSlashGateway = {
  connect: (
    token: string,
    onMessage: (message: IpcMessage) => void,
  ) => Promise<string>;
  invoke: (params: {
    channelId: string;
    botId: string;
    command: string;
    args: string[];
    onMessageUpdate: (message: IpcMessage) => void;
  }) => Promise<IpcMessage | null>;
  close: () => void;
};

export type DirectSlashParameters = {
  token: string;
  channelId: string;
  botId: string;
  command: string;
  args: string[];
  waitForPublicResponse: boolean;
  publicResponseContains?: string | undefined;
  timeoutSeconds: number;
};

async function rejectAfter<T>(
  promise: Promise<T>,
  milliseconds: number,
  message: string,
): Promise<T> {
  const timeout = Promise.withResolvers<T>();
  const timer = setTimeout(() => {
    timeout.reject(new Error(message));
  }, milliseconds);
  try {
    return await Promise.race([promise, timeout.promise]);
  } finally {
    clearTimeout(timer);
  }
}

async function nullAfter<T>(
  promise: Promise<T>,
  milliseconds: number,
): Promise<T | null> {
  const timeout = Promise.withResolvers<null>();
  const timer = setTimeout(() => {
    timeout.resolve(null);
  }, milliseconds);
  try {
    return await Promise.race([promise, timeout.promise]);
  } finally {
    clearTimeout(timer);
  }
}

function remainingMilliseconds(deadline: number): number {
  return Math.max(1, deadline - Date.now());
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class SelfbotDirectSlashGateway implements DirectSlashGateway {
  readonly #client = new ToolkitDiscordUserClient();
  #messageListener: ((message: IpcMessage) => void) | null = null;
  #messageUpdateListener: ((message: IpcMessage) => void) | null = null;

  async connect(
    token: string,
    onMessage: (message: IpcMessage) => void,
  ): Promise<string> {
    this.#messageListener = (message: IpcMessage): void => {
      onMessage(message);
    };
    this.#client.on("messageCreate", this.#messageListener);
    await this.#client.login(token);
    const user = this.#client.user;
    if (user === null) {
      throw new Error("Discord user gateway became ready without a user");
    }
    return user.id;
  }

  async invoke(params: {
    channelId: string;
    botId: string;
    command: string;
    args: string[];
    onMessageUpdate: (message: IpcMessage) => void;
  }): Promise<IpcMessage | null> {
    const channel = await this.#client.fetchChannel(params.channelId);
    if (!isGuildTextChannelType(channel.type)) {
      throw new Error(`Channel ${params.channelId} is not a user text channel`);
    }
    this.#messageUpdateListener = (message): void => {
      params.onMessageUpdate(message);
    };
    this.#client.on("messageUpdate", this.#messageUpdateListener);
    return await this.#client.sendSlash({
      channelId: params.channelId,
      ...(channel.guild_id === undefined ? {} : { guildId: channel.guild_id }),
      botId: params.botId,
      command: params.command,
      args: params.args,
    });
  }

  close(): void {
    if (this.#messageListener !== null) {
      this.#client.off("messageCreate", this.#messageListener);
      this.#messageListener = null;
    }
    if (this.#messageUpdateListener !== null) {
      this.#client.off("messageUpdate", this.#messageUpdateListener);
      this.#messageUpdateListener = null;
    }
    try {
      this.#client.destroy();
    } catch (error) {
      console.error(
        `Discord user gateway teardown failed: ${errorMessage(error)}`,
      );
    }
  }
}

export async function invokeSlashDirect(
  params: DirectSlashParameters,
  gateway: DirectSlashGateway = new SelfbotDirectSlashGateway(),
): Promise<DirectSlashResponse> {
  const deadline = Date.now() + params.timeoutSeconds * 1000;
  let resolvePublicResponse: ((message: IpcMessage) => void) | null = null;
  let resolveReplyUpdate: ((message: IpcMessage) => void) | undefined;
  let replyUpdate: IpcMessage | null = null;
  const updatedMessages = new Map<string, IpcMessage>();
  const replyUpdatePromise = new Promise<IpcMessage>((resolve) => {
    resolveReplyUpdate = resolve;
  });
  const publicResponsePromise = new Promise<IpcMessage>((resolve) => {
    resolvePublicResponse = resolve;
  });
  const onMessage = (message: IpcMessage): void => {
    if (
      params.waitForPublicResponse &&
      messageMatches(message, {
        channelId: params.channelId,
        fromUserId: params.botId,
        contains: params.publicResponseContains,
      })
    ) {
      resolvePublicResponse?.(message);
    }
  };
  const onMessageUpdate = (message: IpcMessage): void => {
    updatedMessages.set(message.id, message);
    if (replyUpdate === null) {
      return;
    }
    if (message.id === replyUpdate.id) {
      resolveReplyUpdate?.(message);
    }
  };

  try {
    if (params.token.length === 0) {
      throw new Error("Direct Discord slash invocation requires a user token");
    }
    const invokingUserId = await rejectAfter(
      gateway.connect(params.token, onMessage),
      remainingMilliseconds(deadline),
      `Discord user gateway did not become ready within ${String(params.timeoutSeconds)} seconds`,
    );
    const reply = await rejectAfter(
      gateway.invoke({ ...params, onMessageUpdate }),
      remainingMilliseconds(deadline),
      `Discord slash invocation did not finish within ${String(params.timeoutSeconds)} seconds`,
    );
    const finalReply =
      reply !== null && isDeferredReply(reply)
        ? await ((): Promise<IpcMessage | null> => {
            replyUpdate = reply;
            const alreadyUpdated = updatedMessages.get(reply.id);
            if (
              alreadyUpdated !== undefined &&
              resolveReplyUpdate !== undefined
            ) {
              resolveReplyUpdate(alreadyUpdated);
            }
            return nullAfter(
              replyUpdatePromise,
              remainingMilliseconds(deadline),
            );
          })()
        : null;
    const publicResponse = params.waitForPublicResponse
      ? await nullAfter(publicResponsePromise, remainingMilliseconds(deadline))
      : null;
    return {
      invoked: true,
      invokingUserId,
      reply: finalReply ?? reply,
      publicResponse,
      publicResponseTimedOut:
        params.waitForPublicResponse && publicResponse === null,
    };
  } finally {
    gateway.close();
  }
}
