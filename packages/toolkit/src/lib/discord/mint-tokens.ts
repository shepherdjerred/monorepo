import path from "node:path";
import { DiscordUserGatewayClient } from "@shepherdjerred/discord-user-gateway";
import {
  buildDiscordRestHeaders,
  resolveLiveClientBuildNumber,
  type DiscordClientProfileName,
  type DiscordClientProperties,
} from "@shepherdjerred/discord-user-gateway/fingerprint";
import {
  checkUserToken,
  logoutUserToken,
  mintHandoffToken,
  type AuthSessionSummary,
} from "@shepherdjerred/discord-user-gateway/handoff";
import type {
  GatewayClientOptions,
  GatewayFetchLike,
} from "@shepherdjerred/discord-user-gateway/protocol";

export const HOMELAB_OP_VAULT = "Homelab";
export const STREAMBOT_OP_ITEM = "streambot-config";
export const ARCADE_OP_ITEM = "Arcade credentials";

export type MintedAccountSummary = {
  readonly userId: string;
  readonly tag: string;
  readonly guildCount: number;
  readonly restStatus: number;
  readonly soakSeconds: number;
  readonly sourceSessions: readonly AuthSessionSummary[];
};

export type MintedAccountResult = MintedAccountSummary & {
  readonly token: string;
};

export type SoakVerificationResult = {
  readonly userId: string;
  readonly tag: string;
  readonly guildCount: number;
  readonly restStatus: number;
  readonly disconnects: readonly {
    readonly code: number;
    readonly reason: string;
  }[];
  readonly invalidated: boolean;
};

export function formatStreambotUserTokens(tokens: readonly string[]): string {
  return tokens.join(",");
}

export function formatArcadeStreamingTokens(tokens: readonly string[]): string {
  return JSON.stringify([...tokens]);
}

/**
 * Ensures Streambot and Arcade never share a Discord user account (their
 * in-memory `UserbotPool`s do not coordinate across pods, and duplicate
 * concurrent sessions increase Discord invalidation risk).
 */
export function assertDisjointPools(params: {
  readonly streambot: readonly MintedAccountSummary[];
  readonly arcade: readonly MintedAccountSummary[];
}): void {
  const seen = new Map<string, string>();
  for (const acct of params.streambot) {
    const existing = seen.get(acct.userId);
    if (existing !== undefined) {
      throw new Error(
        `Duplicate Discord account ${acct.tag} (${acct.userId}) in streambot pool (already assigned to ${existing})`,
      );
    }
    seen.set(acct.userId, "streambot");
  }
  for (const acct of params.arcade) {
    const existing = seen.get(acct.userId);
    if (existing !== undefined) {
      throw new Error(
        `Discord account ${acct.tag} (${acct.userId}) cannot be shared between ${existing} and arcade`,
      );
    }
    seen.set(acct.userId, "arcade");
  }
}

export function buildSoakCheckpoints(soakSeconds: number): readonly number[] {
  if (soakSeconds <= 0) return [0];
  if (soakSeconds <= 15) return [0, soakSeconds];
  if (soakSeconds <= 30) return [0, 15, soakSeconds];
  return [0, 15, 30, soakSeconds];
}

export async function verifyMintedTokenSoak(params: {
  readonly token: string;
  readonly properties: DiscordClientProperties;
  readonly profile: DiscordClientProfileName;
  readonly buildNumber: number;
  readonly soakSeconds: number;
  readonly apiBaseUrl?: string;
  readonly fetchImpl?: GatewayFetchLike;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly createClient?: (
    options: GatewayClientOptions,
  ) => DiscordUserGatewayClient;
}): Promise<SoakVerificationResult> {
  const sleepFn = params.sleep ?? ((ms: number) => Bun.sleep(ms));
  const fetchFn: GatewayFetchLike =
    params.fetchImpl ?? ((input, init) => fetch(input, init));
  const baseUrl = (params.apiBaseUrl ?? "https://discord.com/api/v9").replace(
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

    const restHeaders = buildDiscordRestHeaders({
      properties: params.properties,
      profile: params.profile,
      token: params.token,
    });
    const checkpoints = buildSoakCheckpoints(params.soakSeconds);
    let elapsed = 0;
    let lastStatus = 0;
    for (const sec of checkpoints) {
      if (sec > elapsed) {
        await sleepFn((sec - elapsed) * 1000);
        elapsed = sec;
      }
      const res = await fetchFn(`${baseUrl}/users/@me`, {
        method: "GET",
        headers: restHeaders,
      });
      lastStatus = res.status;
      if (state.invalidated || res.status !== 200 || disconnects.length > 0) {
        break;
      }
    }

    return {
      userId: user.id,
      tag: user.tag,
      guildCount: client.guilds.cache.size,
      restStatus: lastStatus,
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

async function assertSoakHealthy(params: {
  readonly soak: SoakVerificationResult;
  readonly mintedToken: string;
  readonly soakSeconds: number;
  readonly transport: {
    readonly apiBaseUrl?: string;
    readonly fetchImpl?: GatewayFetchLike;
  };
}): Promise<void> {
  const { soak } = params;
  if (
    soak.restStatus === 200 &&
    !soak.invalidated &&
    soak.disconnects.length === 0
  ) {
    return;
  }
  await logoutUserToken({
    token: params.mintedToken,
    ...params.transport,
  }).catch(() => false);
  const disconnectDetail = soak.disconnects
    .map((d) => `${String(d.code)}:${d.reason}`)
    .join(",");
  throw new Error(
    `Minted token failed ${String(params.soakSeconds)}s soak for ${soak.tag}: restStatus=${String(soak.restStatus)} invalidated=${String(soak.invalidated)} disconnects=[${disconnectDetail}]`,
  );
}

export async function mintAndVerifyFromSource(params: {
  readonly sourceToken: string;
  readonly targetProfile: DiscordClientProfileName;
  readonly soakSeconds: number;
  readonly buildNumber?: number;
  readonly apiBaseUrl?: string;
  readonly fetchImpl?: GatewayFetchLike;
  readonly sleep?: (ms: number) => Promise<void>;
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

  const soak = await verifyMintedTokenSoak({
    token: minted.token,
    properties: minted.properties,
    profile: params.targetProfile,
    buildNumber,
    soakSeconds: params.soakSeconds,
    ...transport,
    ...(params.sleep === undefined ? {} : { sleep: params.sleep }),
    ...(params.createClient === undefined
      ? {}
      : { createClient: params.createClient }),
  });

  await assertSoakHealthy({
    soak,
    mintedToken: minted.token,
    soakSeconds: params.soakSeconds,
    transport,
  });

  return {
    token: minted.token,
    userId: soak.userId,
    tag: soak.tag,
    guildCount: soak.guildCount,
    restStatus: soak.restStatus,
    soakSeconds: params.soakSeconds,
    sourceSessions: sourceCheck.sessions,
  };
}

export type OnePasswordEditFn = (params: {
  readonly itemId: string;
  readonly vaultId: string;
  readonly fieldAssignment: string;
}) => Promise<void>;

async function defaultOnePasswordEdit(params: {
  readonly itemId: string;
  readonly vaultId: string;
  readonly fieldAssignment: string;
}): Promise<void> {
  const wrapperPath = path.resolve(
    process.cwd(),
    "scripts/onepassword/with-service-account.sh",
  );
  const proc = Bun.spawn(
    [
      wrapperPath,
      "op",
      "item",
      "edit",
      params.itemId,
      "--vault",
      params.vaultId,
      params.fieldAssignment,
    ],
    {
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    },
  );
  const exitCode = await proc.exited;
  if (exitCode !== 0) {
    const stderr = await new Response(proc.stderr).text();
    throw new Error(
      `1Password edit failed for item ${params.itemId} (exit ${String(exitCode)}): ${stderr.trim()}`,
    );
  }
}

export async function syncMintedTokensToOnePassword(params: {
  readonly streambotTokens: readonly string[];
  readonly arcadeTokens: readonly string[];
  readonly dryRun?: boolean;
  readonly editItem?: OnePasswordEditFn;
}): Promise<{
  readonly dryRun: boolean;
  readonly streambotCount: number;
  readonly arcadeCount: number;
}> {
  const dryRun = params.dryRun === true;
  if (!dryRun) {
    const edit = params.editItem ?? defaultOnePasswordEdit;
    if (params.streambotTokens.length > 0) {
      await edit({
        itemId: STREAMBOT_OP_ITEM,
        vaultId: HOMELAB_OP_VAULT,
        fieldAssignment: `USER_TOKENS[concealed]=${formatStreambotUserTokens(params.streambotTokens)}`,
      });
    }
    if (params.arcadeTokens.length > 0) {
      await edit({
        itemId: ARCADE_OP_ITEM,
        vaultId: HOMELAB_OP_VAULT,
        fieldAssignment: `DISCORD_STREAMING_TOKENS[concealed]=${formatArcadeStreamingTokens(params.arcadeTokens)}`,
      });
    }
  }
  return {
    dryRun,
    streambotCount: params.streambotTokens.length,
    arcadeCount: params.arcadeTokens.length,
  };
}
