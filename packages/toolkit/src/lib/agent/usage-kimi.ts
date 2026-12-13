import { readdir } from "node:fs/promises";
import path from "node:path";
import { defaultHistoryPaths } from "#lib/history/paths.ts";
import { readKimiWire } from "#lib/history/sources/kimi.ts";
import { pathExists } from "#lib/history/sources-shared.ts";
import { readLiveTranscriptUsage, transcriptCost } from "./usage-transcript.ts";
import type { AgentUsage, AgentUsageInput } from "./usage-types.ts";

/** Kimi supplies the actual session ID in its status snapshot. Resolve the
 * main agent's wire by that ID even when several terminals share a workdir. */
export async function readKimiUsage(
  input: AgentUsageInput,
): Promise<Partial<AgentUsage>> {
  const sessionId = input.sessionId;
  if (sessionId === undefined || !/^session_[a-z0-9-]+$/iu.test(sessionId)) {
    return {};
  }
  const root = defaultHistoryPaths(input.home).kimiSessionsDir;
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
      const { usageEvents, effort } = await readKimiWire(wire, null);
      return {
        ...(effort === undefined ? {} : { effort, effortSource: "live" }),
        ...transcriptCost(usageEvents),
      };
    },
  });
}
