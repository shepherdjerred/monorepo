import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import {
  resolveLiveClientBuildNumber,
  type DiscordClientProfileName,
} from "@shepherdjerred/discord-user-gateway/fingerprint";
import {
  checkUserToken,
  logoutUserToken,
} from "@shepherdjerred/discord-user-gateway/handoff";
import {
  mintAndVerifyFromSource,
  type MintedAccountResult,
  type MintedAccountSummary,
} from "@shepherdjerred/discord-user-gateway/mint";
import { z } from "zod";
import {
  assertDisjointPools,
  syncMintedTokensToOnePassword,
} from "#lib/discord/mint-tokens.ts";

type MintTokensCommandOptions = {
  readonly streambotCount: number;
  readonly arcadeCount: number;
  readonly profile: DiscordClientProfileName;
  readonly tokenFile?: string | undefined;
  readonly probeOnly: boolean;
  readonly dryRun: boolean;
  readonly json: boolean;
};

async function readTokensFromInput(
  tokenFile: string | undefined,
): Promise<readonly string[]> {
  const raw =
    tokenFile === undefined
      ? await new Response(Bun.stdin.stream()).text()
      : await readFile(tokenFile, "utf8");
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
}

function summarizeAccount(result: MintedAccountResult): MintedAccountSummary {
  return {
    userId: result.userId,
    tag: result.tag,
    guildCount: result.guildCount,
    heartbeatAcked: result.heartbeatAcked,
    restStatus: result.restStatus,
    sessionsStatus: result.sessionsStatus,
    sourceSessions: result.sourceSessions,
  };
}

export function validatePersistOptions(
  options: Pick<
    MintTokensCommandOptions,
    "probeOnly" | "profile" | "streambotCount" | "arcadeCount"
  >,
): void {
  if (options.probeOnly) return;
  if (options.profile !== "chrome") {
    throw new Error(
      `Persisting tokens to 1Password requires --profile chrome (Streambot and Arcade identify as Chrome). Got "${options.profile}". Use --probe-only to test other profiles.`,
    );
  }
  if (options.streambotCount < 1 || options.arcadeCount < 1) {
    throw new Error(
      "Full pool rotation requires both --streambot >= 1 and --arcade >= 1 so disjoint accounts are verified across both pools.",
    );
  }
}

export function assertProbeCleanupHealthy(params: {
  readonly sacrificialLogoutOk: boolean;
  readonly sourceStillAliveOk: boolean;
  readonly sourceStillAliveStatus: number;
}): void {
  if (!params.sacrificialLogoutOk) {
    throw new Error(
      "Probe FAILED: sacrificial handoff token logout (/auth/logout) failed",
    );
  }
  if (!params.sourceStillAliveOk) {
    throw new Error(
      `Probe FAILED: source session check returned HTTP ${String(params.sourceStillAliveStatus)} after probe`,
    );
  }
}

async function runProbeOnly(params: {
  readonly tokens: readonly string[];
  readonly profile: DiscordClientProfileName;
  readonly buildNumber: number;
  readonly json: boolean;
}): Promise<void> {
  const sourceToken = params.tokens[0];
  if (sourceToken === undefined) {
    throw new Error(
      "No source token provided. Pipe 1 token on stdin or pass --token-file <path>.",
    );
  }
  const result = await mintAndVerifyFromSource({
    sourceToken,
    targetProfile: params.profile,
    buildNumber: params.buildNumber,
  });
  const loggedOut = await logoutUserToken({ token: result.token });
  const postSource = await checkUserToken({
    token: sourceToken,
    includeSessions: false,
  });
  const report = {
    mode: "probe-only" as const,
    profile: params.profile,
    buildNumber: params.buildNumber,
    account: summarizeAccount(result),
    sacrificialLogoutOk: loggedOut,
    sourceStillAliveStatus: postSource.status,
  };
  if (params.json) {
    console.log(JSON.stringify(report, null, 2));
  }
  assertProbeCleanupHealthy({
    sacrificialLogoutOk: loggedOut,
    sourceStillAliveOk: postSource.ok,
    sourceStillAliveStatus: postSource.status,
  });
  if (!params.json) {
    console.log(
      `Probe PASSED for ${report.account.tag} (${report.account.userId}, guilds=${String(report.account.guildCount)}, heartbeatAck=${String(report.account.heartbeatAcked)}, /users/@me=${String(report.account.restStatus)}, /auth/sessions=${String(report.account.sessionsStatus)}, sacrificialLogout=${String(loggedOut)}, sourceHttp=${String(postSource.status)})`,
    );
  }
}

function printMintOutput(params: {
  readonly profile: DiscordClientProfileName;
  readonly buildNumber: number;
  readonly dryRun: boolean;
  readonly streambot: readonly MintedAccountSummary[];
  readonly arcade: readonly MintedAccountSummary[];
  readonly json: boolean;
}): void {
  if (params.json) {
    console.log(
      JSON.stringify(
        {
          mode: "mint",
          profile: params.profile,
          buildNumber: params.buildNumber,
          dryRun: params.dryRun,
          streambot: params.streambot,
          arcade: params.arcade,
        },
        null,
        2,
      ),
    );
    return;
  }
  const action = params.dryRun ? "[dry-run] Verified" : "Minted and synced";
  console.log(
    `${action} ${String(params.streambot.length)} Streambot + ${String(params.arcade.length)} Arcade token(s) (profile=${params.profile}, build=${String(params.buildNumber)}):`,
  );
  for (const s of params.streambot) {
    console.log(
      `  streambot: ${s.tag} (${s.userId}, guilds=${String(s.guildCount)}, heartbeatAck=${String(s.heartbeatAcked)}, /users/@me=${String(s.restStatus)})`,
    );
  }
  for (const a of params.arcade) {
    console.log(
      `  arcade:    ${a.tag} (${a.userId}, guilds=${String(a.guildCount)}, heartbeatAck=${String(a.heartbeatAcked)}, /users/@me=${String(a.restStatus)})`,
    );
  }
}

async function mintTokensCommand(
  options: MintTokensCommandOptions,
): Promise<void> {
  validatePersistOptions(options);
  const tokens = await readTokensFromInput(options.tokenFile);
  const buildNumber = await resolveLiveClientBuildNumber();

  if (options.probeOnly) {
    await runProbeOnly({
      tokens,
      profile: options.profile,
      buildNumber,
      json: options.json,
    });
    return;
  }

  const required = options.streambotCount + options.arcadeCount;
  if (tokens.length !== required) {
    throw new Error(
      `Expected ${String(required)} newline-separated source token(s) (${String(options.streambotCount)} streambot + ${String(options.arcadeCount)} arcade), received ${String(tokens.length)}`,
    );
  }

  const streambotResults: MintedAccountResult[] = [];
  const arcadeResults: MintedAccountResult[] = [];

  for (const [idx, sourceToken] of tokens.entries()) {
    const minted = await mintAndVerifyFromSource({
      sourceToken,
      targetProfile: options.profile,
      buildNumber,
    });
    if (idx < options.streambotCount) {
      streambotResults.push(minted);
    } else {
      arcadeResults.push(minted);
    }
  }

  const streambotSummaries = streambotResults.map((item) =>
    summarizeAccount(item),
  );
  const arcadeSummaries = arcadeResults.map((item) => summarizeAccount(item));
  assertDisjointPools({
    streambot: streambotSummaries,
    arcade: arcadeSummaries,
  });

  const sync = await syncMintedTokensToOnePassword({
    streambotTokens: streambotResults.map((item) => item.token),
    arcadeTokens: arcadeResults.map((item) => item.token),
    dryRun: options.dryRun,
  });

  printMintOutput({
    profile: options.profile,
    buildNumber,
    dryRun: sync.dryRun,
    streambot: streambotSummaries,
    arcade: arcadeSummaries,
    json: options.json,
  });
}

const ProfileNameSchema = z.enum([
  "chrome",
  "safari",
  "firefox",
  "edge",
  "discord_desktop",
]);

function parseProfileName(raw: string | undefined): DiscordClientProfileName {
  const parsed = ProfileNameSchema.safeParse(raw ?? "chrome");
  if (!parsed.success) {
    throw new Error(
      `Unsupported --profile "${String(raw)}". Expected one of: chrome, safari, firefox, edge, discord_desktop`,
    );
  }
  return parsed.data;
}

export async function handleMintTokens(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      streambot: { type: "string" },
      arcade: { type: "string" },
      profile: { type: "string" },
      "token-file": { type: "string" },
      "probe-only": { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      json: { type: "boolean", default: false },
    },
    allowPositionals: false,
  });
  const probeOnly = values["probe-only"];
  const streambotCount = Number.parseInt(values.streambot ?? "2", 10);
  const arcadeCount = Number.parseInt(values.arcade ?? "1", 10);
  if (!Number.isInteger(streambotCount) || streambotCount < 0) {
    throw new Error("--streambot must be a non-negative integer");
  }
  if (!Number.isInteger(arcadeCount) || arcadeCount < 0) {
    throw new Error("--arcade must be a non-negative integer");
  }
  await mintTokensCommand({
    streambotCount,
    arcadeCount,
    profile: parseProfileName(values.profile),
    tokenFile: values["token-file"],
    probeOnly,
    dryRun: values["dry-run"],
    json: values.json,
  });
}
