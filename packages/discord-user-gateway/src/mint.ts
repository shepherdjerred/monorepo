import {
  buildDiscordRestHeaders,
  resolveLiveClientBuildNumber,
  type DiscordClientProfileName,
  type DiscordClientProperties,
} from "./fingerprint.ts";
import {
  checkUserToken,
  logoutUserToken,
  mintHandoffToken,
  type AuthSessionSummary,
} from "./handoff.ts";
import { DiscordUserGatewayClient } from "./index.ts";
import {
  DISCORD_API_BASE_URL,
  GATEWAY_OPCODES,
  type GatewayClientOptions,
  type GatewayFetchLike,
} from "./protocol.ts";

const DEFAULT_HEARTBEAT_ACK_TIMEOUT_MS = 15_000;

export type MintedAccountSummary = {
  readonly userId: string;
  readonly tag: string;
  readonly guildCount: number;
  readonly heartbeatAcked: boolean;
  readonly restStatus: number;
  readonly sessionsStatus: number;
  readonly sourceSessions: readonly AuthSessionSummary[];
};

export type MintedAccountResult = MintedAccountSummary & {
  readonly token: string;
};

type LiveVerificationResult = {
  readonly userId: string;
  readonly tag: string;
  readonly guildCount: number;
  readonly heartbeatAcked: boolean;
  readonly restStatus: number;
  readonly sessionsStatus: number;
  readonly disconnects: readonly {
    readonly code: number;
    readonly reason: string;
  }[];
  readonly invalidated: boolean;
};

function awaitHeartbeatAck(
  client: DiscordUserGatewayClient,
  timeoutMs: number,
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (acked: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      client.off("heartbeatAck", onAck);
      client.off("shardDisconnect", onStop);
      client.off("invalidated", onStop);
      resolve(acked);
    };
    const onAck = () => {
      finish(true);
    };
    const onStop = () => {
      finish(false);
    };
    const timer = setTimeout(() => {
      finish(false);
    }, timeoutMs);
    client.once("heartbeatAck", onAck);
    client.once("shardDisconnect", onStop);
    client.once("invalidated", onStop);
    client.sendOpcode(GATEWAY_OPCODES.HEARTBEAT, null);
  });
}

/**
 * Verifies a newly minted token using live protocol evidence (no fixed soak
 * timer): gateway `READY`, a live `HEARTBEAT` -> `HEARTBEAT_ACK` round-trip,
 * and authenticated `GET /users/@me` + `GET /auth/sessions` returning HTTP 200
 * with matching `X-Super-Properties`.
 */
async function verifyMintedTokenLive(params: {
  readonly token: string;
  readonly properties: DiscordClientProperties;
  readonly profile: DiscordClientProfileName;
  readonly buildNumber: number;
  readonly heartbeatTimeoutMs?: number;
  readonly apiBaseUrl?: string;
  readonly fetchImpl?: GatewayFetchLike;
  readonly createClient?: (
    options: GatewayClientOptions,
  ) => DiscordUserGatewayClient;
}): Promise<LiveVerificationResult> {
  const fetchFn: GatewayFetchLike =
    params.fetchImpl ?? ((input, init) => fetch(input, init));
  const baseUrl = (params.apiBaseUrl ?? DISCORD_API_BASE_URL).replace(
    /\/+$/,
    "",
  );
  const clientOptions: GatewayClientOptions = {
    profile: params.profile,
    properties: params.properties,
    resolveBuildNumber: () => Promise.resolve(params.buildNumber),
    ...(params.apiBaseUrl === undefined
      ? {}
      : { apiBaseUrl: params.apiBaseUrl }),
    ...(params.fetchImpl === undefined ? {} : { fetchImpl: params.fetchImpl }),
  };
  const client =
    params.createClient === undefined
      ? new DiscordUserGatewayClient(clientOptions)
      : params.createClient(clientOptions);

  const disconnects: { readonly code: number; readonly reason: string }[] = [];
  const state = { invalidated: false };
  client.on("shardDisconnect", (ev) => {
    disconnects.push({ code: ev.code, reason: ev.reason });
  });
  client.on("invalidated", () => {
    state.invalidated = true;
  });

  try {
    await client.login(params.token);
    const user = client.user;
    if (user === null) {
      throw new Error("Discord gateway reached READY without a user object");
    }

    const heartbeatAcked = await awaitHeartbeatAck(
      client,
      params.heartbeatTimeoutMs ?? DEFAULT_HEARTBEAT_ACK_TIMEOUT_MS,
    );

    const restHeaders = buildDiscordRestHeaders({
      properties: params.properties,
      profile: params.profile,
      token: params.token,
    });
    const [meRes, sessionsRes] = await Promise.all([
      fetchFn(`${baseUrl}/users/@me`, { method: "GET", headers: restHeaders }),
      fetchFn(`${baseUrl}/auth/sessions`, {
        method: "GET",
        headers: restHeaders,
      }),
    ]);

    return {
      userId: user.id,
      tag: user.tag,
      guildCount: client.guilds.cache.size,
      heartbeatAcked,
      restStatus: meRes.status,
      sessionsStatus: sessionsRes.status,
      disconnects,
      invalidated: state.invalidated,
    };
  } finally {
    client.destroy();
  }
}

function buildTransportOptions(params: {
  readonly apiBaseUrl?: string;
  readonly fetchImpl?: GatewayFetchLike;
}): {
  readonly apiBaseUrl?: string;
  readonly fetchImpl?: GatewayFetchLike;
} {
  return {
    ...(params.apiBaseUrl === undefined
      ? {}
      : { apiBaseUrl: params.apiBaseUrl }),
    ...(params.fetchImpl === undefined ? {} : { fetchImpl: params.fetchImpl }),
  };
}

async function assertVerificationHealthy(params: {
  readonly check: LiveVerificationResult;
  readonly mintedToken: string;
  readonly transport: {
    readonly apiBaseUrl?: string;
    readonly fetchImpl?: GatewayFetchLike;
  };
}): Promise<void> {
  const { check } = params;
  const healthy =
    check.heartbeatAcked &&
    check.restStatus === 200 &&
    check.sessionsStatus === 200 &&
    !check.invalidated &&
    check.disconnects.length === 0;
  if (healthy) return;

  // A rejected token still works until it is revoked, so say whether it was.
  let revoked: string;
  try {
    revoked = String(
      await logoutUserToken({
        token: params.mintedToken,
        ...params.transport,
      }),
    );
  } catch (error) {
    revoked = `false (${error instanceof Error ? error.message : String(error)})`;
  }
  const disconnectDetail = check.disconnects
    .map((d) => `${String(d.code)}:${d.reason}`)
    .join(",");
  throw new Error(
    `Minted token failed live verification for ${check.tag}: heartbeatAcked=${String(check.heartbeatAcked)} restStatus=${String(check.restStatus)} sessionsStatus=${String(check.sessionsStatus)} invalidated=${String(check.invalidated)} disconnects=[${disconnectDetail}] revoked=${revoked}`,
  );
}

export async function mintAndVerifyFromSource(params: {
  readonly sourceToken: string;
  readonly targetProfile: DiscordClientProfileName;
  readonly buildNumber?: number;
  readonly heartbeatTimeoutMs?: number;
  readonly apiBaseUrl?: string;
  readonly fetchImpl?: GatewayFetchLike;
  readonly createClient?: (
    options: GatewayClientOptions,
  ) => DiscordUserGatewayClient;
}): Promise<MintedAccountResult> {
  const transport = buildTransportOptions(params);
  const sourceCheck = await checkUserToken({
    token: params.sourceToken,
    ...transport,
  });
  if (!sourceCheck.ok) {
    throw new Error(
      `Source token check failed with HTTP ${String(sourceCheck.status)}`,
    );
  }

  const buildNumber =
    params.buildNumber ??
    (await resolveLiveClientBuildNumber(
      params.fetchImpl === undefined
        ? undefined
        : { fetchImpl: params.fetchImpl },
    ));

  const minted = await mintHandoffToken({
    sourceToken: params.sourceToken,
    targetProfile: params.targetProfile,
    buildNumber,
    ...transport,
  });

  const check = await verifyMintedTokenLive({
    token: minted.token,
    properties: minted.properties,
    profile: params.targetProfile,
    buildNumber,
    ...transport,
    ...(params.heartbeatTimeoutMs === undefined
      ? {}
      : { heartbeatTimeoutMs: params.heartbeatTimeoutMs }),
    ...(params.createClient === undefined
      ? {}
      : { createClient: params.createClient }),
  });

  await assertVerificationHealthy({
    check,
    mintedToken: minted.token,
    transport,
  });

  return {
    token: minted.token,
    userId: check.userId,
    tag: check.tag,
    guildCount: check.guildCount,
    heartbeatAcked: check.heartbeatAcked,
    restStatus: check.restStatus,
    sessionsStatus: check.sessionsStatus,
    sourceSessions: sourceCheck.sessions,
  };
}
