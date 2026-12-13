import path from "node:path";
import { z } from "zod";
import type { UsageEventEntry } from "#lib/history/types.ts";
import { pricingCatalogFingerprint } from "#lib/history/usage-cost.ts";
import { defaultAgentReporterPaths, writePrivateJson } from "./state.ts";
import {
  AgentUsageSchema,
  LocalTerminalIdSchema,
  type AgentUsage,
} from "./usage-types.ts";

// Live usage is advisory. Bound work on a poll even if an agent's full
// transcript is huge. The separate History command can still index it.
const MAX_LIVE_TRANSCRIPT_BYTES = 32 * 1024 * 1024;
const TranscriptUsageSchema = AgentUsageSchema.omit({ provider: true });
const CachedUsageSchema = z.object({
  fingerprint: z.string(),
  usage: TranscriptUsageSchema,
});
let pricingFingerprint: string | undefined;

function transcriptFingerprint(stat: {
  ino: number;
  size: number;
  mtimeMs: number;
}): string {
  return `${String(stat.ino)}:${String(stat.size)}:${String(stat.mtimeMs)}`;
}

export async function readLiveTranscriptUsage({
  home,
  provider,
  terminalId,
  filePath,
  read,
}: {
  home: string;
  provider: "kimi" | "muse";
  terminalId: string;
  filePath: string;
  read: () => Promise<Partial<AgentUsage>>;
}): Promise<Partial<AgentUsage>> {
  const id = LocalTerminalIdSchema.parse(terminalId);
  const stat = await Bun.file(filePath).stat();
  if (!stat.isFile() || stat.size > MAX_LIVE_TRANSCRIPT_BYTES) return {};
  pricingFingerprint ??= pricingCatalogFingerprint();
  const fingerprint = `${pricingFingerprint}:${filePath}:${transcriptFingerprint(stat)}`;
  const cachePath = path.join(
    defaultAgentReporterPaths(home).root,
    "usage-cache",
    `${provider}-${id}.json`,
  );
  const cacheFile = Bun.file(cachePath);
  if (await cacheFile.exists()) {
    try {
      const cache = CachedUsageSchema.safeParse(await cacheFile.json());
      if (cache.success && cache.data.fingerprint === fingerprint) {
        return cache.data.usage;
      }
    } catch {
      // Cache is derived. Re-read its source if it cannot be loaded.
    }
  }
  const usage = await read();
  if (
    transcriptFingerprint(await Bun.file(filePath).stat()) ===
    transcriptFingerprint(stat)
  ) {
    await writePrivateJson(cachePath, { fingerprint, usage }).catch(() => {
      // A cache write is optional; the parsed result is still usable.
    });
  }
  return usage;
}

export function transcriptCost(
  events: readonly UsageEventEntry[],
): Pick<AgentUsage, "costUsd" | "costKind" | "costScope"> {
  if (
    !events.some((event) => event.costUsd !== null) ||
    events.some((event) => !event.costComplete)
  ) {
    return {};
  }
  return {
    costUsd: events.reduce((sum, event) => sum + (event.costUsd ?? 0), 0),
    costKind: "api-equivalent",
    costScope: "session",
  };
}
