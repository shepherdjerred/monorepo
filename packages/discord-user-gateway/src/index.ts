import { createNativeWebSocket, resolveLoginBootstrap } from "./bootstrap.ts";
import { GatewaySessionState } from "./dispatch.ts";
import { GatewayEventHub, type GatewayEventListenerMap } from "./events.ts";
import {
  DEFAULT_CLIENT_BUILD_NUMBER,
  buildClientProperties,
  buildGatewayUpgradeHeaders,
  type DiscordClientProfileName,
  type DiscordClientProperties,
} from "./fingerprint.ts";
import { GatewayTransport } from "./gateway.ts";
import {
  DEFAULT_GATEWAY_URL,
  DEFAULT_RECONNECT_DELAY_MS,
  DISCORD_API_BASE_URL,
  DiscordGatewayCloseError,
  GATEWAY_OPCODES,
  HelloDataSchema,
  InvalidSessionDataSchema,
  NON_RESUMABLE_CLOSE_CODES,
  RESUMABLE_CLOSE_CODE,
  buildIdentifyPayload,
  buildResumePayload,
  buildResumeUrl,
  parseGatewayPayload,
  type GatewayClientOptions,
  type GatewayFetchLike,
  type GatewayPayload,
  type GatewayUser,
  type GatewayWsBroadcastPayload,
  type GuildCacheView,
  type ShardDisconnectEvent,
} from "./protocol.ts";
import { discordRestRequest, postStreamPreview } from "./rest.ts";

type PendingLogin = {
  readonly resolve: (token: string) => void;
  readonly reject: (error: Error) => void;
};

export { DiscordGatewayCloseError } from "./protocol.ts";

/**
 * Minimal Discord Gateway v9 client for user accounts (voice + Go-Live + REST).
 * Uses native `WebSocket`, native `fetch`, and `zod` with zero other runtime deps.
 */
export class DiscordUserGatewayClient {
  private readonly events = new GatewayEventHub();
  private readonly state = new GatewaySessionState();
  private readonly explicitGatewayUrl: string | undefined;
  private readonly gatewayUrl: string;
  private readonly apiBaseUrl: string;
  private readonly profile: DiscordClientProfileName | undefined;
  private readonly explicitProperties: DiscordClientProperties | undefined;
  private readonly capabilities: number | undefined;
  private readonly fetchImpl: GatewayFetchLike | undefined;
  private readonly resolveBuildNumber: (() => Promise<number>) | undefined;
  private readonly transport: GatewayTransport;

  private pendingLogin: PendingLogin | null = null;
  private activeToken: string | null = null;
  private activeProperties: DiscordClientProperties | null = null;
  private activeGatewayUrl: string;
  private shouldResume = false;
  private destroyed = false;
  private invalidated = false;

  readonly ws: {
    readonly broadcast: (payload: GatewayWsBroadcastPayload) => void;
  };
  readonly guilds: { readonly cache: GuildCacheView };

  constructor(options: GatewayClientOptions = {}) {
    this.explicitGatewayUrl = options.gatewayUrl;
    this.gatewayUrl = options.gatewayUrl ?? DEFAULT_GATEWAY_URL;
    this.activeGatewayUrl = this.gatewayUrl;
    this.apiBaseUrl = options.apiBaseUrl ?? DISCORD_API_BASE_URL;
    this.profile = options.profile;
    this.explicitProperties = options.properties;
    this.capabilities = options.capabilities;
    this.fetchImpl = options.fetchImpl;
    this.resolveBuildNumber = options.resolveBuildNumber;
    this.transport = new GatewayTransport({
      createWebSocket: options.createWebSocket ?? createNativeWebSocket,
      reconnectDelayMs: options.reconnectDelayMs ?? DEFAULT_RECONNECT_DELAY_MS,
      getSequence: () => this.state.lastSequence,
      onMessage: (raw) => {
        this.handleRawMessage(raw);
      },
      onClose: (event) => {
        this.handleSocketClose(event);
      },
      onError: (error) => {
        this.events.emitError(error);
      },
      onZombie: () => {
        this.triggerResumeReconnect("Heartbeat ACK timed out");
      },
      ...(options.random === undefined ? {} : { random: options.random }),
    });
    this.ws = {
      broadcast: (payload) => {
        this.sendOpcode(payload.op, payload.d);
      },
    };
    this.guilds = { cache: this.state.createGuildCacheView() };
  }

  get user(): GatewayUser | null {
    return this.state.user;
  }
  get token(): string | null {
    return this.activeToken;
  }
  get sessionId(): string | null {
    return this.state.sessionId;
  }
  get clientProperties(): DiscordClientProperties | null {
    return this.activeProperties;
  }
  guildIds(): readonly string[] {
    return this.state.guildIds();
  }

  on<K extends keyof GatewayEventListenerMap>(
    event: K,
    listener: GatewayEventListenerMap[K],
  ): this {
    this.events.on(event, listener);
    return this;
  }
  once<K extends keyof GatewayEventListenerMap>(
    event: K,
    listener: GatewayEventListenerMap[K],
  ): this {
    this.events.once(event, listener);
    return this;
  }
  off<K extends keyof GatewayEventListenerMap>(
    event: K,
    listener: GatewayEventListenerMap[K],
  ): this {
    this.events.off(event, listener);
    return this;
  }
  listenerCount(event: keyof GatewayEventListenerMap): number {
    return this.events.listenerCount(event);
  }
  sendOpcode(op: number, d: unknown): void {
    this.transport.sendJson({ op, d });
  }

  async restRequest(params: {
    readonly path: string;
    readonly method?: string;
    readonly body?: unknown;
    readonly auth?: boolean;
    readonly route?: string;
  }): Promise<unknown> {
    const includeAuth = params.auth !== false;
    if (includeAuth && this.activeToken === null) {
      throw new Error("Discord gateway client is not logged in");
    }
    return await discordRestRequest({
      ...params,
      apiBaseUrl: this.apiBaseUrl,
      ...(includeAuth &&
        this.activeToken !== null && { token: this.activeToken }),
      ...(this.activeProperties !== null && {
        properties: this.activeProperties,
      }),
      ...(this.fetchImpl !== undefined && { fetchImpl: this.fetchImpl }),
    });
  }

  async postStreamPreview(
    streamKey: string,
    thumbnailDataUrl: string,
  ): Promise<void> {
    if (this.activeToken === null) {
      throw new Error("Discord gateway client is not logged in");
    }
    await postStreamPreview({
      token: this.activeToken,
      streamKey,
      thumbnailDataUrl,
      apiBaseUrl: this.apiBaseUrl,
      ...(this.activeProperties !== null && {
        properties: this.activeProperties,
      }),
      ...(this.fetchImpl !== undefined && { fetchImpl: this.fetchImpl }),
    });
  }

  async login(token: string): Promise<string> {
    if (token.trim().length === 0) {
      throw new Error("Discord gateway token must not be empty");
    }
    this.transport.stop(1000, "Restarting login");
    this.state.resetAll();
    this.shouldResume = false;
    this.destroyed = false;
    this.invalidated = false;
    this.activeToken = token;

    const bootstrap = await resolveLoginBootstrap({
      explicitGatewayUrl: this.explicitGatewayUrl,
      fallbackGatewayUrl: this.gatewayUrl,
      profile: this.profile,
      explicitProperties: this.explicitProperties,
      fetchImpl: this.fetchImpl,
      resolveBuildNumber: this.resolveBuildNumber,
      onError: (error) => {
        this.events.emitError(error);
      },
    });
    if (this.isDestroyed()) throw new Error("Discord gateway client destroyed");

    this.activeProperties = bootstrap.properties;
    this.activeGatewayUrl = bootstrap.gatewayUrl;
    return await new Promise<string>((resolve, reject) => {
      this.pendingLogin = { resolve, reject };
      this.connect(bootstrap.gatewayUrl);
    });
  }

  destroy(): void {
    this.destroyed = true;
    this.transport.stop(1000, "Client destroyed");
    this.rejectPendingLogin(new Error("Discord gateway client destroyed"));
    this.events.clear();
  }

  private isDestroyed(): boolean {
    return this.destroyed;
  }

  private connect(url: string): void {
    if (this.destroyed || this.invalidated) return;
    const headers =
      this.activeProperties === null
        ? undefined
        : buildGatewayUpgradeHeaders(this.activeProperties);
    this.transport.connect(url, headers);
  }

  private handleRawMessage(raw: string): void {
    let payload: GatewayPayload;
    try {
      payload = parseGatewayPayload(raw);
    } catch (error) {
      this.events.emitError(
        error instanceof Error
          ? error
          : new Error("Failed to parse gateway payload", { cause: error }),
      );
      return;
    }
    if (typeof payload.s === "number") this.state.lastSequence = payload.s;
    this.routeOpcode(payload);
  }

  private routeOpcode(payload: GatewayPayload): void {
    switch (payload.op) {
      case GATEWAY_OPCODES.HELLO:
        this.handleHello(payload.d);
        break;
      case GATEWAY_OPCODES.HEARTBEAT:
        this.transport.heartbeat.sendImmediate();
        break;
      case GATEWAY_OPCODES.HEARTBEAT_ACK:
        this.transport.heartbeat.acknowledge();
        this.events.emitHeartbeatAck();
        break;
      case GATEWAY_OPCODES.DISPATCH:
        this.handleDispatch(payload);
        break;
      case GATEWAY_OPCODES.RECONNECT:
        this.triggerResumeReconnect("Gateway requested reconnect");
        break;
      case GATEWAY_OPCODES.INVALID_SESSION:
        this.handleInvalidSession(payload.d);
        break;
      default:
        break;
    }
  }

  private handleHello(data: unknown): void {
    const parsed = HelloDataSchema.safeParse(data);
    if (!parsed.success) {
      this.events.emitError(
        new Error(`Invalid HELLO payload: ${parsed.error.message}`),
      );
      return;
    }
    this.transport.heartbeat.start(parsed.data.heartbeat_interval);
    if (this.activeToken === null) return;
    const properties =
      this.activeProperties ??
      buildClientProperties(
        DEFAULT_CLIENT_BUILD_NUMBER,
        this.profile === undefined ? undefined : { profile: this.profile },
      );
    this.transport.sendJson(
      this.shouldResume && this.state.sessionId !== null
        ? buildResumePayload({
            token: this.activeToken,
            sessionId: this.state.sessionId,
            seq: this.state.lastSequence,
          })
        : buildIdentifyPayload(this.activeToken, properties, this.capabilities),
    );
  }

  private handleDispatch(payload: GatewayPayload): void {
    const eventName = payload.t;
    if (typeof eventName !== "string") return;
    if (eventName === "READY") {
      const result = this.state.applyReady(payload.d);
      if (!result.ok) {
        this.events.emitError(result.error);
        return;
      }
      this.shouldResume = false;
      this.events.emitReady();
      this.resolvePendingLogin();
    } else {
      if (eventName === "RESUMED") {
        this.shouldResume = false;
        this.events.emitShardResume();
      }
      if (eventName === "GUILD_CREATE") this.state.applyGuildCreate(payload.d);
      if (eventName === "GUILD_DELETE") this.state.applyGuildDelete(payload.d);
    }
    this.events.emitRaw({
      t: eventName,
      d: payload.d,
      s: this.state.lastSequence,
    });
  }

  private handleInvalidSession(data: unknown): void {
    const parsed = InvalidSessionDataSchema.safeParse(data);
    if (parsed.success && parsed.data && this.state.sessionId !== null) {
      this.triggerResumeReconnect("Resumable INVALID_SESSION");
      return;
    }
    this.invalidateSession(new Error("Discord gateway session invalidated"));
  }

  private handleSocketClose(event: ShardDisconnectEvent): void {
    this.events.emitShardDisconnect(event);
    if (this.destroyed || this.invalidated) return;
    if (NON_RESUMABLE_CLOSE_CODES.has(event.code)) {
      this.invalidateSession(new DiscordGatewayCloseError(event.code));
      return;
    }
    this.shouldResume = this.state.sessionId !== null;
    this.scheduleReconnect(`socket closed (${String(event.code)})`);
  }

  private triggerResumeReconnect(reason: string): void {
    this.shouldResume = this.state.sessionId !== null;
    this.transport.stop(RESUMABLE_CLOSE_CODE, reason);
    this.scheduleReconnect(reason);
  }

  private scheduleReconnect(reason: string): void {
    if (this.destroyed || this.invalidated) return;
    this.events.emitShardReconnecting({ reason, resuming: this.shouldResume });
    const targetUrl = this.shouldResume
      ? buildResumeUrl(this.state.resumeGatewayUrl, this.activeGatewayUrl)
      : this.activeGatewayUrl;
    this.transport.scheduleReconnect(() => {
      this.connect(targetUrl);
    });
  }

  private invalidateSession(error: Error): void {
    this.invalidated = true;
    this.transport.stop(1000, "Session invalidated");
    this.state.clearSession();
    this.shouldResume = false;
    this.events.emitInvalidated();
    this.rejectPendingLogin(error);
  }

  private resolvePendingLogin(): void {
    if (this.pendingLogin === null || this.activeToken === null) return;
    const { resolve } = this.pendingLogin;
    this.pendingLogin = null;
    resolve(this.activeToken);
  }
  private rejectPendingLogin(error: Error): void {
    if (this.pendingLogin === null) return;
    const { reject } = this.pendingLogin;
    this.pendingLogin = null;
    reject(error);
  }
}
