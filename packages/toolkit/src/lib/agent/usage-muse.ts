import path from "node:path";
import { MODELS } from "@shepherdjerred/llm-models";
import { z } from "zod";
import {
  collectDescendantPids,
  snapshotOsProcesses,
} from "#lib/tend/process-probe.ts";
import type { OsProcessEntry } from "#lib/tend/types.ts";
import {
  catalogCost,
  epochTimestamp,
  jsonLines,
  museRoot,
  optionalUsageNumber,
  parseRecord,
  readImmutableDatabase,
  requiredUsageNumber,
  rows,
  stringValue,
  usageEventEntry,
  type UsageCounts,
  type UsageEventEntry,
  type UsageFieldLocation,
} from "./usage-helpers.ts";
import { readLiveTranscriptUsage, transcriptCost } from "./usage-transcript.ts";
import type { AgentUsage, AgentUsageInput } from "./usage-types.ts";

const SOURCE = "Muse";
const MICROSECONDS_PER_MS = 1000;

const MuseSessionSchema = z.object({
  session_id: z.string().min(1),
  session_dir: z.string().min(1),
  session_log_path: z.string().min(1),
});
type MuseSession = z.infer<typeof MuseSessionSchema>;

let processSnapshot: ReturnType<typeof snapshotOsProcesses> | undefined;

function isRetentionLine(record: Record<string, unknown>): boolean {
  return (
    record["retained_frame"] !== undefined ||
    record["retained_marker"] !== undefined
  );
}

function museUsageCounts(
  usage: Record<string, unknown>,
  location: UsageFieldLocation,
): UsageCounts {
  const inputTokens = requiredUsageNumber(
    SOURCE,
    usage,
    "input_tokens",
    location,
  );
  const cacheRead =
    usage["cache_read_tokens"] === undefined
      ? optionalUsageNumber(SOURCE, usage, "cached_tokens", location)
      : optionalUsageNumber(SOURCE, usage, "cache_read_tokens", location);
  const cacheWrite = optionalUsageNumber(
    SOURCE,
    usage,
    "cache_write_tokens",
    location,
  );
  if (cacheRead > inputTokens) {
    throw new Error(
      `Muse usage reports more cache-read than input tokens on line ${String(location.lineNumber)} in ${location.filePath}`,
    );
  }
  if (cacheWrite > 0) {
    throw new Error(
      `Muse usage reports cache-write tokens, whose billing convention is unverified, on line ${String(location.lineNumber)} in ${location.filePath}`,
    );
  }
  return {
    inputTokens,
    outputTokens: requiredUsageNumber(SOURCE, usage, "output_tokens", location),
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    cachedInputTokens: cacheRead,
    reasoningTokens: optionalUsageNumber(
      SOURCE,
      usage,
      "reasoning_tokens",
      location,
    ),
  };
}

function isZeroUsage(counts: UsageCounts): boolean {
  return (
    counts.inputTokens === 0 &&
    counts.outputTokens === 0 &&
    counts.cachedInputTokens === 0 &&
    counts.reasoningTokens === 0
  );
}

function museUsageEvent(
  event: Record<string, unknown>,
  occurredAt: string,
  location: UsageFieldLocation,
): UsageEventEntry | null {
  const usage = parseRecord(event["usage"]);
  if (usage === null) {
    throw new Error(
      `Malformed Muse model_completed record on line ${String(location.lineNumber)} in ${location.filePath}`,
    );
  }
  const counts = museUsageCounts(usage, location);
  const model = stringValue(event["model"]);
  if (model === null) {
    if (isZeroUsage(counts)) return null;
    throw new Error(
      `Malformed Muse model_completed record on line ${String(location.lineNumber)} in ${location.filePath}`,
    );
  }
  return usageEventEntry(
    occurredAt,
    model,
    counts,
    catalogCost([model], counts, MODELS, occurredAt),
  );
}

async function readMuseUsageEvents(
  filePath: string,
): Promise<readonly UsageEventEntry[]> {
  const usageEvents: UsageEventEntry[] = [];
  for await (const { record, location } of jsonLines(SOURCE, filePath)) {
    if (record === null || isRetentionLine(record)) continue;
    const payloadType = stringValue(record["payload_type"]);
    const payload = parseRecord(record["payload"]);
    if (payloadType !== "runtime.session" || payload === null) continue;
    const event = parseRecord(payload["event"]);
    if (
      event === null ||
      stringValue(payload["kind"]) !== "run" ||
      stringValue(event["kind"]) !== "model_completed"
    ) {
      continue;
    }
    const createdAt = epochTimestamp(
      record["recorded_at"],
      MICROSECONDS_PER_MS,
      {
        source: SOURCE,
        label: "event",
        location,
      },
    );
    const usageEvent = museUsageEvent(event, createdAt, location);
    if (usageEvent !== null) usageEvents.push(usageEvent);
  }
  return usageEvents;
}

async function findMuseSessions(
  root: string,
  input: AgentUsageInput,
): Promise<MuseSession[]> {
  const dbPath = path.join(root, "session-index.db");
  if (!(await Bun.file(dbPath).exists())) return [];
  const database = await readImmutableDatabase(dbPath, "Muse");
  try {
    const select = `SELECT session_id, session_dir, session_log_path
      FROM sessions WHERE msp_kind = 'root' AND layout = 'session_jsonl'`;
    if (input.sessionId !== undefined) {
      return rows(database, `${select} AND session_id = ?`, MuseSessionSchema, [
        input.sessionId,
      ]);
    }
    if (input.cwd === undefined) return [];
    const cwdMatch =
      process.platform === "win32"
        ? "replace(workspace_root, char(92), '/') = ? COLLATE NOCASE"
        : "workspace_root = ?";
    const cwd =
      process.platform === "win32"
        ? input.cwd.replaceAll("\\", "/")
        : input.cwd;
    return rows(database, `${select} AND ${cwdMatch}`, MuseSessionSchema, [
      cwd,
    ]);
  } finally {
    database.close();
  }
}

function underRoot(root: string, candidate: string): string | undefined {
  const absolute = path.resolve(root, candidate);
  const relative = path.relative(root, absolute);
  if (
    relative === ".." ||
    relative.length === 0 ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    return undefined;
  }
  return absolute;
}

async function liveMuseOwner(
  sessionDir: string,
): Promise<{ pid: number; mtimeMs: number } | undefined> {
  const lock = Bun.file(path.join(sessionDir, ".session.lock"));
  if (!(await lock.exists())) return undefined;
  const { mtimeMs, size } = await lock.stat();
  if (size > 128) return undefined;
  const body = await lock.text();
  const pid = Number(/^pid=(\d+)\s*$/mu.exec(body)?.[1]);
  if (!Number.isSafeInteger(pid) || pid < 1 || !/^role=serve\s*$/mu.test(body))
    return undefined;
  return { pid, mtimeMs };
}

function ownsLock(
  owner: Awaited<ReturnType<typeof liveMuseOwner>>,
  terminalPids: ReadonlySet<number>,
  processes: ReadonlyMap<number, OsProcessEntry>,
): boolean {
  if (owner === undefined || !terminalPids.has(owner.pid)) return false;
  const proc = processes.get(owner.pid);
  if (proc === undefined) return false;
  const executable = proc.command.replaceAll("\\", "/").split("/").at(-1) ?? "";
  return (
    /^muse(?:-bin-[\w.-]+)?(?:\.exe)?$/iu.test(executable) &&
    /(?:^|\s)serve(?:\s|$)/u.test(proc.args) &&
    owner.mtimeMs >= Date.now() - proc.elapsedSeconds * 1000 - 2000
  );
}

export async function readMuseUsage(
  input: AgentUsageInput,
  processes?: ReadonlyMap<number, OsProcessEntry>,
): Promise<Partial<AgentUsage>> {
  const root = museRoot(input.home);
  const sessions = await findMuseSessions(root, input);
  if (sessions.length === 0) return {};
  const terminalRoots = [input.pid, input.foregroundPid].filter(
    (pid) => pid !== undefined,
  );
  if (input.sessionId === undefined && terminalRoots.length === 0) return {};

  const matches =
    input.sessionId === undefined
      ? await liveMuseSessions(root, sessions, terminalRoots, processes)
      : sessions;
  const session = matches[0];
  if (session === undefined || matches.length !== 1) return {};
  const log = underRoot(root, session.session_log_path);
  if (log === undefined) return {};
  const usage = await readLiveTranscriptUsage({
    home: input.home,
    provider: "muse",
    terminalId: input.id,
    filePath: log,
    read: async () => {
      const usageEvents = await readMuseUsageEvents(log);
      const model = usageEvents.at(-1)?.model;
      return {
        ...(model === undefined ? {} : { model, modelSource: "live" }),
        ...transcriptCost(usageEvents),
      };
    },
  });
  return { ...usage, sessionId: session.session_id };
}

/** The lock's live `muse serve` process must belong to this terminal.
 * Workspace and freshness alone cannot attribute simultaneous sessions. */
async function liveMuseSessions(
  root: string,
  sessions: readonly MuseSession[],
  terminalRoots: readonly number[],
  processesOverride?: ReadonlyMap<number, OsProcessEntry>,
): Promise<MuseSession[]> {
  const candidates = await Promise.all(
    sessions.map(async (session) => {
      const directory = underRoot(root, session.session_dir);
      const owner =
        directory === undefined ? undefined : await liveMuseOwner(directory);
      return { session, owner };
    }),
  );
  if (!candidates.some(({ owner }) => owner !== undefined)) return [];
  const processes =
    processesOverride ?? (await (processSnapshot ??= snapshotOsProcesses({})));
  const pids = collectDescendantPids(terminalRoots, processes);
  return candidates
    .filter(({ owner }) => ownsLock(owner, pids, processes))
    .map(({ session }) => session);
}
