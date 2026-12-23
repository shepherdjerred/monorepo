import { readdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { normalizeHarnessName } from "#lib/agent/daemon-entry.ts";
import { validSessionId } from "#lib/agent/resume-command.ts";
import type { LocalSessionRecord } from "#lib/agent/state.ts";

export const UsageSessionRecordSchema = z.looseObject({
  launchId: z.string().min(1),
  session: z.looseObject({
    provider: z.string().min(1),
    sessionId: z.string().min(1).optional(),
    model: z.string().min(1).optional(),
    effort: z.string().min(1).optional(),
  }),
});

export type UsageSessionRecord = z.infer<typeof UsageSessionRecordSchema>;

function toUsageLocalSession(
  hcTerminal: string,
  record: UsageSessionRecord,
): LocalSessionRecord | null {
  const harness = normalizeHarnessName(record.session.provider);
  const sessionId = validSessionId(record.session.sessionId?.trim());
  if (harness === undefined || sessionId === null) return null;
  return {
    agentKey: `${harness}:${sessionId}`,
    harness,
    sessionId,
    launchId: record.launchId,
    hcTerminal,
    ...(record.session.model === undefined
      ? {}
      : { model: record.session.model }),
    ...(record.session.effort === undefined
      ? {}
      : { effort: record.session.effort }),
  };
}

async function readSingleUsageSession(
  dirPath: string,
  fileName: string,
): Promise<LocalSessionRecord | null> {
  const hcTerminal = fileName.slice(0, -".json".length).trim();
  if (hcTerminal.length === 0) return null;
  try {
    const text = await Bun.file(path.join(dirPath, fileName)).text();
    const parsed = UsageSessionRecordSchema.safeParse(JSON.parse(text));
    return parsed.success ? toUsageLocalSession(hcTerminal, parsed.data) : null;
  } catch {
    return null;
  }
}

/**
 * Reads `~/.local/state/agent-reporter/usage/<terminal>.json` snapshots written
 * by the shared statusline helper so harnesses without local session hook files
 * (such as Antigravity) bind their Herdr terminal to `<harness>:<sessionId>`.
 */
export async function readUsageSessionRecords(
  usageDir: string,
): Promise<LocalSessionRecord[]> {
  let names: string[];
  try {
    names = await readdir(usageDir);
  } catch {
    return [];
  }
  const records: LocalSessionRecord[] = [];
  for (const name of names.toSorted()) {
    if (!name.endsWith(".json")) continue;
    const record = await readSingleUsageSession(usageDir, name);
    if (record !== null) records.push(record);
  }
  return records;
}
