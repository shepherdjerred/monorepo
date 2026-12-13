import path from "node:path";
import { z } from "zod";
import { defaultHistoryPaths } from "#lib/history/paths.ts";
import { readMuseTranscript } from "#lib/history/sources/muse-transcript.ts";
import { readImmutableDatabase, rows } from "#lib/history/sources-shared.ts";
import {
  collectDescendantPids,
  snapshotOsProcesses,
} from "#lib/tend/process-probe.ts";
import type { OsProcessEntry } from "#lib/tend/types.ts";
import { readLiveTranscriptUsage, transcriptCost } from "./usage-transcript.ts";
import type { AgentUsage, AgentUsageInput } from "./usage-types.ts";

const MuseSessionSchema = z.object({
  session_id: z.string().min(1),
  session_dir: z.string().min(1),
  session_log_path: z.string().min(1),
});
type MuseSession = z.infer<typeof MuseSessionSchema>;

let processSnapshot: ReturnType<typeof snapshotOsProcesses> | undefined;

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
  const root = defaultHistoryPaths(input.home).museRoot;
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
      const { usageEvents } = await readMuseTranscript(log, null);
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
