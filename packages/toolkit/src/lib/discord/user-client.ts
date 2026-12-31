import { DiscordUserGatewayClient } from "@shepherdjerred/discord-user-gateway";
import { buildSlashInteraction } from "@shepherdjerred/discord-user-gateway/interactions";
import type {
  GatewayClientOptions,
  GatewayDispatchPayload,
  GatewayUser,
  GatewayWsBroadcastPayload,
} from "@shepherdjerred/discord-user-gateway/protocol";
import { DiscordRateLimitError } from "@shepherdjerred/discord-user-gateway/rest";
import {
  RawDiscordChannelSchema,
  RawDiscordGuildSchema,
  RawDiscordMessageSchema,
  RawGuildMemberSchema,
  RawGuildRoleSchema,
  RawGuildSummarySchema,
  type RawDiscordChannel,
  type RawDiscordMessage,
} from "@shepherdjerred/discord-user-gateway/schemas";
import { z } from "zod";
import { mapRawDiscordMessage } from "#lib/discord/map-messages.ts";
import type { IpcMessage } from "#lib/discord/ipc.ts";

type MessageEventListener = (
  message: IpcMessage,
  raw: RawDiscordMessage,
) => void;

type UserClientEventMap = {
  readonly ready: () => void;
  readonly error: (error: Error) => void;
  readonly messageCreate: MessageEventListener;
  readonly messageUpdate: MessageEventListener;
};

type UserClientBuckets = {
  [K in keyof UserClientEventMap]: Set<UserClientEventMap[K]>;
};

export type UserRequestLimits = {
  /** Smallest gap between two requests. */
  readonly minIntervalMs: number;
  /** A longer Retry-After fails the read instead of holding it open. */
  readonly maxRetryWaitMs: number;
};

const NO_REQUEST_LIMITS: UserRequestLimits = {
  minIntervalMs: 0,
  maxRetryWaitMs: Number.POSITIVE_INFINITY,
};

/**
 * Toolkit Discord user client backed by `@shepherdjerred/discord-user-gateway`.
 * Retries GET requests once on HTTP 429; never retries write mutations.
 */
export class ToolkitDiscordUserClient {
  private readonly gateway: DiscordUserGatewayClient;
  private readonly guildNames = new Map<string, string>();
  private readonly listeners: UserClientBuckets = {
    ready: new Set(),
    error: new Set(),
    messageCreate: new Set(),
    messageUpdate: new Set(),
  };
  readonly ws: {
    readonly broadcast: (payload: GatewayWsBroadcastPayload) => void;
  };

  private nextRequestAt = 0;

  constructor(
    options: GatewayClientOptions = {},
    private readonly limits: UserRequestLimits = NO_REQUEST_LIMITS,
  ) {
    this.gateway = new DiscordUserGatewayClient(options);
    this.ws = this.gateway.ws;
    this.gateway.on("raw", (packet) => {
      this.handleRawDispatch(packet);
    });
    this.gateway.on("ready", () => {
      for (const listener of this.listeners.ready) listener();
    });
    this.gateway.on("error", (error) => {
      for (const listener of this.listeners.error) listener(error);
    });
  }

  get user(): GatewayUser | null {
    return this.gateway.user;
  }

  get sessionId(): string | null {
    return this.gateway.sessionId;
  }

  listGuilds(): { readonly id: string; readonly name: string }[] {
    return this.gateway.guildIds().map((id) => ({
      id,
      name: this.guildNames.get(id) ?? id,
    }));
  }

  on<K extends keyof UserClientEventMap>(
    event: K,
    listener: UserClientEventMap[K],
  ): this {
    this.listeners[event].add(listener);
    return this;
  }

  off<K extends keyof UserClientEventMap>(
    event: K,
    listener: UserClientEventMap[K],
  ): this {
    this.listeners[event].delete(listener);
    return this;
  }

  listenerCount(event: keyof UserClientEventMap): number {
    return this.listeners[event].size;
  }

  async login(token: string): Promise<string> {
    return await this.gateway.login(token);
  }

  destroy(): void {
    this.listeners.ready.clear();
    this.listeners.error.clear();
    this.listeners.messageCreate.clear();
    this.listeners.messageUpdate.clear();
    this.gateway.destroy();
  }

  private async pace(): Promise<void> {
    const now = Date.now();
    const slot = Math.max(now, this.nextRequestAt);
    this.nextRequestAt = slot + this.limits.minIntervalMs;
    if (slot > now) await Bun.sleep(slot - now);
  }

  /** GET with one rate-limit wait+retry on HTTP 429. */
  async restGet(path: string, auth = true): Promise<unknown> {
    await this.pace();
    try {
      return await this.gateway.restRequest({ path, method: "GET", auth });
    } catch (error) {
      if (
        error instanceof DiscordRateLimitError &&
        error.timeout > 0 &&
        error.timeout <= this.limits.maxRetryWaitMs
      ) {
        await Bun.sleep(error.timeout);
        return await this.gateway.restRequest({ path, method: "GET", auth });
      }
      throw error;
    }
  }

  /** Write mutation — never retries on HTTP 429. */
  async restMutate(
    method: "POST" | "PATCH" | "DELETE",
    path: string,
    body?: unknown,
  ): Promise<unknown> {
    await this.pace();
    return await this.gateway.restRequest({
      path,
      method,
      ...(body === undefined ? {} : { body }),
    });
  }

  async fetchChannel(channelId: string): Promise<RawDiscordChannel> {
    return RawDiscordChannelSchema.parse(
      await this.restGet(`/channels/${channelId}`),
    );
  }

  async fetchGuild(guildId: string) {
    return RawDiscordGuildSchema.parse(
      await this.restGet(`/guilds/${guildId}`),
    );
  }

  async fetchGuildMember(guildId: string, userId: string) {
    return RawGuildMemberSchema.parse(
      await this.restGet(`/guilds/${guildId}/members/${userId}`),
    );
  }

  async fetchGuildRoles(guildId: string) {
    return z
      .array(RawGuildRoleSchema)
      .parse(await this.restGet(`/guilds/${guildId}/roles`));
  }

  async fetchGuildChannels(guildId: string): Promise<RawDiscordChannel[]> {
    return z
      .array(RawDiscordChannelSchema)
      .parse(await this.restGet(`/guilds/${guildId}/channels`));
  }

  async fetchApplicationCommandIndex(guildId: string): Promise<unknown> {
    return await this.restGet(`/guilds/${guildId}/application-command-index`);
  }

  async fetchMessages(channelId: string, limit: number): Promise<IpcMessage[]> {
    const raw = z
      .array(RawDiscordMessageSchema)
      .parse(
        await this.restGet(
          `/channels/${channelId}/messages?limit=${String(limit)}`,
        ),
      );
    return raw.map((message) => mapRawDiscordMessage(message)).toReversed();
  }

  async fetchRawMessage(
    channelId: string,
    messageId: string,
  ): Promise<RawDiscordMessage> {
    return RawDiscordMessageSchema.parse(
      await this.restGet(`/channels/${channelId}/messages/${messageId}`),
    );
  }

  async sendMessage(
    channelId: string,
    content: string,
  ): Promise<RawDiscordMessage> {
    return RawDiscordMessageSchema.parse(
      await this.restMutate("POST", `/channels/${channelId}/messages`, {
        content,
      }),
    );
  }

  async editMessage(
    channelId: string,
    messageId: string,
    content: string,
  ): Promise<RawDiscordMessage> {
    return RawDiscordMessageSchema.parse(
      await this.restMutate(
        "PATCH",
        `/channels/${channelId}/messages/${messageId}`,
        { content },
      ),
    );
  }

  async sendSlash(params: {
    readonly channelId: string;
    readonly guildId?: string;
    readonly botId: string;
    readonly command: string;
    readonly args: readonly string[];
    readonly timeoutMs?: number;
  }): Promise<IpcMessage | null> {
    const channel =
      params.guildId === undefined
        ? await this.fetchChannel(params.channelId)
        : undefined;
    const guildId = params.guildId ?? channel?.guild_id;
    if (guildId === undefined) {
      throw new Error(`Channel ${params.channelId} has no guild_id`);
    }

    const interaction = buildSlashInteraction({
      ...params,
      index: await this.fetchApplicationCommandIndex(guildId),
      guildId,
      sessionId: this.sessionId,
    });

    // Register the reply waiter BEFORE sending POST /interactions.
    let resolveReply: ((message: IpcMessage | null) => void) | undefined;
    const replyPromise = new Promise<IpcMessage | null>((resolve) => {
      resolveReply = resolve;
    });
    const timer = setTimeout(() => {
      resolveReply?.(null);
    }, params.timeoutMs ?? 15_000);
    const onMessage: MessageEventListener = (mapped, raw) => {
      if (
        raw.channel_id === params.channelId &&
        String(raw.nonce) === interaction.nonce
      ) {
        clearTimeout(timer);
        resolveReply?.(mapped);
      }
    };
    this.listeners.messageCreate.add(onMessage);

    try {
      await this.restMutate("POST", "/interactions", interaction);
      return await replyPromise;
    } finally {
      clearTimeout(timer);
      this.listeners.messageCreate.delete(onMessage);
    }
  }

  /** Test seam: emit a synthetic MESSAGE_CREATE dispatch through the normal pipeline. */
  emitSyntheticMessageCreate(raw: RawDiscordMessage): void {
    const mapped = mapRawDiscordMessage(raw);
    for (const listener of this.listeners.messageCreate) {
      listener(mapped, raw);
    }
  }

  private handleRawDispatch(packet: GatewayDispatchPayload): void {
    switch (packet.t) {
      case "READY":
        this.recordReadyGuilds(packet.d);
        break;
      case "GUILD_CREATE":
        this.recordGuildSummary(packet.d);
        break;
      case "MESSAGE_CREATE":
        this.emitMessageDispatch("messageCreate", packet.d);
        break;
      case "MESSAGE_UPDATE":
        this.emitMessageDispatch("messageUpdate", packet.d);
        break;
      default:
        break;
    }
  }

  private recordReadyGuilds(data: unknown): void {
    const parsed = z
      .object({ guilds: z.array(RawGuildSummarySchema).default([]) })
      .safeParse(data);
    if (!parsed.success) return;
    for (const guild of parsed.data.guilds) {
      const name = guild.name ?? guild.properties?.name;
      if (name !== undefined) this.guildNames.set(guild.id, name);
    }
  }

  private recordGuildSummary(data: unknown): void {
    const parsed = RawGuildSummarySchema.safeParse(data);
    if (!parsed.success) return;
    const name = parsed.data.name ?? parsed.data.properties?.name;
    if (name !== undefined) {
      this.guildNames.set(parsed.data.id, name);
    }
  }

  private emitMessageDispatch(
    event: "messageCreate" | "messageUpdate",
    data: unknown,
  ): void {
    const parsed = RawDiscordMessageSchema.safeParse(data);
    if (!parsed.success) return;
    const mapped = mapRawDiscordMessage(parsed.data);
    for (const listener of this.listeners[event]) {
      listener(mapped, parsed.data);
    }
  }
}
