import { readFile } from "node:fs/promises";
import {
  resolveLiveClientBuildNumber,
  type DiscordClientProfileName,
} from "@shepherdjerred/discord-user-gateway/fingerprint";
import {
  checkUserToken,
  logoutUserToken,
} from "@shepherdjerred/discord-user-gateway/handoff";
import {
  assertDisjointPools,
  mintAndVerifyFromSource,
  syncMintedTokensToOnePassword,
  type MintedAccountResult,
  type MintedAccountSummary,
} from "#lib/discord/mint-tokens.ts";

export type MintTokensCommandOptions = {
  readonly streambotCount: number;
  readonly arcadeCount: number;
  readonly profile: DiscordClientProfileName;
  readonly soakSeconds: number;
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
    restStatus: result.restStatus,
    soakSeconds: result.soakSeconds,
    sourceSessions: result.sourceSessions,
  };
}

async function runProbeOnly(params: {
  readonly tokens: readonly string[];
  readonly profile: DiscordClientProfileName;
  readonly soakSeconds: number;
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
    soakSeconds: params.soakSeconds,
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
    return;
  }
  console.log(
    `Probe PASSED for ${report.account.tag} (${report.account.userId}, guilds=${String(report.account.guildCount)}, soak=${String(report.account.soakSeconds)}s, /users/@me=${String(report.account.restStatus)}, sacrificialLogout=${String(loggedOut)}, sourceHttp=${String(postSource.status)})`,
  );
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
      `  streambot: ${s.tag} (${s.userId}, guilds=${String(s.guildCount)}, /users/@me=${String(s.restStatus)})`,
    );
  }
  for (const a of params.arcade) {
    console.log(
      `  arcade:    ${a.tag} (${a.userId}, guilds=${String(a.guildCount)}, /users/@me=${String(a.restStatus)})`,
    );
  }
}

export async function mintTokensCommand(
  options: MintTokensCommandOptions,
): Promise<void> {
  const tokens = await readTokensFromInput(options.tokenFile);
  const buildNumber = await resolveLiveClientBuildNumber();

  if (options.probeOnly) {
    await runProbeOnly({
      tokens,
      profile: options.profile,
      soakSeconds: options.soakSeconds,
      buildNumber,
      json: options.json,
    });
    return;
  }

  const required = options.streambotCount + options.arcadeCount;
  if (required <= 0) {
    throw new Error("Specify at least one token via --streambot or --arcade");
  }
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
      soakSeconds: options.soakSeconds,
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
