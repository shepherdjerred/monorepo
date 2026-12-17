import { readdir } from "node:fs/promises";
import path from "node:path";
import { MODELS } from "@shepherdjerred/llm-models";
import {
  catalogCost,
  epochTimestamp,
  jsonLines,
  kimiSessionsDir,
  optionalUsageNumber,
  parseRecord,
  pathExists,
  requiredUsageNumber,
  resolveKimiModelCandidates,
  stringValue,
  usageEventEntry,
  type UsageCounts,
  type UsageEventEntry,
  type UsageFieldLocation,
} from "./usage-helpers.ts";
import { readLiveTranscriptUsage, transcriptCost } from "./usage-transcript.ts";
import type { AgentUsage, AgentUsageInput } from "./usage-types.ts";

const SOURCE = "Kimi";

function kimiUsageEvent(
  record: Record<string, unknown>,
  location: UsageFieldLocation,
): UsageEventEntry | null {
  const scope = stringValue(record["usageScope"]);
  if (scope === null) {
    throw new Error(
      `Kimi usage record missing its usageScope on line ${String(location.lineNumber)} in ${location.filePath}`,
    );
  }
  if (scope !== "turn") return null;
  const usage = parseRecord(record["usage"]);
  const model = stringValue(record["model"]);
  if (usage === null || model === null) {
    throw new Error(
      `Malformed Kimi usage record on line ${String(location.lineNumber)} in ${location.filePath}`,
    );
  }
  const counts: UsageCounts = {
    inputTokens: requiredUsageNumber(SOURCE, usage, "inputOther", location),
    outputTokens: requiredUsageNumber(SOURCE, usage, "output", location),
    cacheReadTokens: optionalUsageNumber(
      SOURCE,
      usage,
      "inputCacheRead",
      location,
    ),
    cacheCreationTokens: optionalUsageNumber(
      SOURCE,
      usage,
      "inputCacheCreation",
      location,
    ),
    cachedInputTokens: 0,
    reasoningTokens: 0,
  };
  const occurredAt = epochTimestamp(record["time"], 1, {
    source: SOURCE,
    label: "usage record",
    location,
  });
  return usageEventEntry(
    occurredAt,
    model,
    counts,
    catalogCost(resolveKimiModelCandidates(model), counts, MODELS, occurredAt),
  );
}

function kimiEffort(
  type: string | null,
  record: Record<string, unknown>,
): string | null {
  if (
    type === "profile.bind" ||
    type === "config.update" ||
    (type === "llm.request" && record["kind"] === "loop")
  ) {
    return (
      stringValue(record["thinkingEffort"]) ??
      stringValue(record["thinkingLevel"])
    );
  }
  return null;
}

async function readKimiWireUsage(filePath: string): Promise<{
  readonly usageEvents: readonly UsageEventEntry[];
  readonly effort: string | undefined;
}> {
  const usageEvents: UsageEventEntry[] = [];
  let effort: string | undefined;
  for await (const { record, location } of jsonLines(SOURCE, filePath)) {
    if (record === null) continue;
    const type = stringValue(record["type"]);
    if (type === "usage.record") {
      const event = kimiUsageEvent(record, location);
      if (event !== null) usageEvents.push(event);
      continue;
    }
    const nextEffort = kimiEffort(type, record);
    if (nextEffort !== null) effort = nextEffort;
  }
  return { usageEvents, effort };
}

/** Kimi supplies the actual session ID in its status snapshot. Resolve the
 * main agent's wire by that ID even when several terminals share a workdir. */
export async function readKimiUsage(
  input: AgentUsageInput,
): Promise<Partial<AgentUsage>> {
  const sessionId = input.sessionId;
  if (sessionId === undefined || !/^session_[a-z0-9-]+$/iu.test(sessionId)) {
    return {};
  }
  const root = kimiSessionsDir(input.home);
  if (!(await pathExists(root))) return {};
  const workdirs = await readdir(root, { withFileTypes: true });
  const matches = await Promise.all(
    workdirs
      .filter((entry) => entry.isDirectory())
      .map(async ({ name }) => {
        const wire = path.join(
          root,
          name,
          sessionId,
          "agents",
          "main",
          "wire.jsonl",
        );
        return (await Bun.file(wire).exists()) ? wire : undefined;
      }),
  );
  const files = matches.filter((file) => file !== undefined);
  const wire = files[0];
  if (wire === undefined || files.length !== 1) return {};

  return readLiveTranscriptUsage({
    home: input.home,
    provider: "kimi",
    terminalId: input.id,
    filePath: wire,
    read: async () => {
      const { usageEvents, effort } = await readKimiWireUsage(wire);
      return {
        ...(effort === undefined ? {} : { effort, effortSource: "live" }),
        ...transcriptCost(usageEvents),
      };
    },
  });
}
