import { z } from "zod";
import type {
  DiscordClientProfileName,
  DiscordClientProperties,
} from "./fingerprint.ts";

export const DEFAULT_GATEWAY_URL =
  "wss://gateway.discord.gg/?v=9&encoding=json";
export const DISCORD_API_BASE_URL = "https://discord.com/api/v9";
export const DEFAULT_RECONNECT_DELAY_MS = 1000;
export const RESUMABLE_CLOSE_CODE = 4000;
export const WS_READY_STATE_OPEN = 1;
export const DEFAULT_GATEWAY_CAPABILITIES = 1_767_421;

export const GATEWAY_OPCODES = {
  DISPATCH: 0,
  HEARTBEAT: 1,
  IDENTIFY: 2,
  VOICE_STATE_UPDATE: 4,
  RESUME: 6,
  RECONNECT: 7,
  INVALID_SESSION: 9,
  HELLO: 10,
  HEARTBEAT_ACK: 11,
  STREAM_CREATE: 18,
  STREAM_DELETE: 19,
  STREAM_SET_PAUSED: 22,
} as const;

/** Discord Gateway close codes that indicate a permanently non-resumable session. */
export const NON_RESUMABLE_CLOSE_CODES: ReadonlySet<number> = new Set([
  4003, // Not authenticated / session invalidated
  4004, // Authentication failed
  4010, // Invalid shard
  4011, // Sharding required
  4012, // Invalid API version
  4013, // Invalid intent(s)
  4014, // Disallowed intent(s)
]);

export const GatewayPayloadSchema = z.object({
  op: z.number().int(),
  d: z.unknown(),
  s: z.number().int().nullable().optional(),
  t: z.string().nullable().optional(),
});

export type GatewayPayload = z.infer<typeof GatewayPayloadSchema>;

export const HelloDataSchema = z.object({
  heartbeat_interval: z.number().positive(),
});

export const ReadyUserSchema = z.object({
  id: z.string().min(1),
  username: z.string(),
  discriminator: z.string().optional(),
  mfa_enabled: z.boolean().optional(),
});

export const ReadyGuildSchema = z.object({
  id: z.string().min(1),
});

export const ReadyDataSchema = z.object({
  user: ReadyUserSchema,
  session_id: z.string().min(1),
  resume_gateway_url: z.string().optional(),
  guilds: z.array(ReadyGuildSchema).default([]),
});

export const GuildCreateDataSchema = z.object({
  id: z.string().min(1),
});

export const GuildDeleteDataSchema = z.object({
  id: z.string().min(1),
  unavailable: z.boolean().optional(),
});

export const InvalidSessionDataSchema = z.boolean();

export type GatewayUser = {
  readonly id: string;
  readonly username: string;
  readonly tag: string;
  readonly mfaEnabled: boolean;
};

export type GatewayDispatchPayload = {
  readonly t: string;
  readonly d: unknown;
  readonly s: number | null;
};

/** A Gateway close that prevents the client from resuming its session. */
export class DiscordGatewayCloseError extends Error {
  constructor(readonly code: number) {
    super(`Discord gateway closed with non-resumable code ${String(code)}`);
    this.name = "DiscordGatewayCloseError";
  }
}

export type ShardDisconnectEvent = {
  readonly code: number;
  readonly reason: string;
  readonly wasClean: boolean;
};

export type ShardReconnectingEvent = {
  readonly reason: string;
  readonly resuming: boolean;
};

export type GatewayWsBroadcastPayload = {
  readonly op: number;
  readonly d: unknown;
};

export type GuildCacheView = {
  readonly size: number;
  readonly has: (guildId: string) => boolean;
  readonly keys: () => IterableIterator<string>;
};

export type GatewaySocketEventType = "message" | "close" | "error";

/** Minimal WebSocket surface required by the gateway client (satisfied by native `WebSocket`). */
export type GatewaySocketLike = {
  readonly readyState: number;
  readonly send: (data: string) => void;
  readonly close: (code?: number, reason?: string) => void;
  readonly addEventListener: (
    type: GatewaySocketEventType,
    listener: (event: Event) => void,
  ) => void;
  readonly removeEventListener: (
    type: GatewaySocketEventType,
    listener: (event: Event) => void,
  ) => void;
};

export type GatewayWebSocketFactory = (
  url: string,
  headers?: Readonly<Record<string, string>>,
) => GatewaySocketLike;

export type GatewayFetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

export type GatewayClientOptions = {
  readonly gatewayUrl?: string;
  readonly apiBaseUrl?: string;
  readonly profile?: DiscordClientProfileName;
  readonly properties?: DiscordClientProperties;
  readonly capabilities?: number;
  readonly createWebSocket?: GatewayWebSocketFactory;
  readonly fetchImpl?: GatewayFetchLike;
  readonly reconnectDelayMs?: number;
  readonly resolveBuildNumber?: () => Promise<number>;
  readonly random?: () => number;
};

export function formatUserTag(user: {
  readonly username: string;
  readonly discriminator?: string | undefined;
}): string {
  if (
    user.discriminator === undefined ||
    user.discriminator === "" ||
    user.discriminator === "0"
  ) {
    return user.username;
  }
  return `${user.username}#${user.discriminator}`;
}

export function buildIdentifyPayload(
  token: string,
  properties: DiscordClientProperties,
  capabilities: number = DEFAULT_GATEWAY_CAPABILITIES,
): GatewayWsBroadcastPayload {
  const {
    client_heartbeat_session_id: _omittedInIdentify,
    ...identifyProperties
  } = properties;
  return {
    op: GATEWAY_OPCODES.IDENTIFY,
    d: {
      token,
      capabilities,
      properties: {
        ...identifyProperties,
        is_fast_connect: false,
        gateway_connect_reasons: "AppSkeleton",
      },
      presence: {
        status: "unknown",
        since: 0,
        activities: [],
        afk: false,
      },
      compress: false,
      client_state: {
        guild_versions: {},
      },
    },
  };
}

export function buildResumePayload(params: {
  readonly token: string;
  readonly sessionId: string;
  readonly seq: number | null;
}): GatewayWsBroadcastPayload {
  return {
    op: GATEWAY_OPCODES.RESUME,
    d: {
      token: params.token,
      session_id: params.sessionId,
      seq: params.seq,
    },
  };
}

export function buildResumeUrl(
  resumeGatewayUrl: string | null,
  fallbackUrl: string,
): string {
  if (resumeGatewayUrl === null || resumeGatewayUrl.trim().length === 0) {
    return fallbackUrl;
  }
  const url = new URL(resumeGatewayUrl);
  if (!url.searchParams.has("v")) {
    url.searchParams.set("v", "9");
  }
  if (!url.searchParams.has("encoding")) {
    url.searchParams.set("encoding", "json");
  }
  return url.toString();
}

export function decodeGatewayMessageData(data: unknown): string | null {
  if (typeof data === "string") {
    return data;
  }
  if (data instanceof ArrayBuffer) {
    return new TextDecoder().decode(data);
  }
  if (ArrayBuffer.isView(data)) {
    return new TextDecoder().decode(
      new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    );
  }
  return null;
}

export function parseGatewayPayload(raw: string): GatewayPayload {
  const parsed: unknown = JSON.parse(raw);
  return GatewayPayloadSchema.parse(parsed);
}
