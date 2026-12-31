import path from "node:path";
import type { MintedAccountSummary } from "@shepherdjerred/discord-user-gateway/mint";

const HOMELAB_OP_VAULT = "Homelab (Kubernetes)";
const STREAMBOT_OP_ITEM = "streambot-config";
const ARCADE_OP_ITEM = "Arcade credentials";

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

type OnePasswordEditFn = (params: {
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
