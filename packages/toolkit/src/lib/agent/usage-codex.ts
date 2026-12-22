import { Buffer } from "node:buffer";
import { stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { parseRecord, pricingCatalogFingerprint } from "./usage-helpers.ts";
import {
  defaultAgentReporterPaths,
  readLocalJson,
  writePrivateJson,
} from "./state.ts";
import {
  applyCodexUsageEvent,
  CodexUsageSummarySchema,
  type CodexUsageSummary,
} from "./usage-codex-events.ts";
import { isLiveDescendantPid } from "./usage-launch.ts";
import type { AgentUsage, AgentUsageInput } from "./usage-types.ts";

const CodexRestartBindingSchema = z.object({
  pid: z.number().int().positive(),
  created: z.number(),
  start: z.string().min(1),
  thread: z.string().min(1),
  transcript: z.string().min(1),
});

const CachedUsageSchema = z.object({
  sessionId: z.string(),
  path: z.string(),
  pricing: z.string(),
  dev: z.number(),
  ino: z.number(),
  offset: z.number().int().nonnegative(),
  size: z.number().int().nonnegative(),
  modifiedMs: z.number(),
  caughtUp: z.boolean(),
  state: CodexUsageSummarySchema,
});

const MAX_HEADER_BYTES = 128 * 1024;
const MAX_BYTES_PER_POLL = 32 * 1024 * 1024;
const catalogFingerprint = pricingCatalogFingerprint();

type ThreadBinding = { sessionId: string; rollout?: string | undefined };

export function matchesRestartBindingPid(
  recordPid: number,
  input: Pick<AgentUsageInput, "foregroundPid" | "pid" | "processes">,
): boolean {
  return (
    recordPid === input.foregroundPid ||
    isLiveDescendantPid(
      recordPid,
      [input.foregroundPid, input.pid],
      input.processes,
    )
  );
}

/** Existing Mac sessions have a process-start fingerprint recorded by the theme hook. */
async function readRestartBinding(
  input: AgentUsageInput,
): Promise<ThreadBinding | undefined> {
  if (
    process.platform !== "darwin" ||
    (input.foregroundPid === undefined && input.pid === undefined) ||
    input.createdMs === undefined
  )
    return undefined;
  const record = await readLocalJson(
    path.join(
      defaultAgentReporterPaths(input.home).codexRestartIdentitiesDir,
      `${input.id}.json`,
    ),
    CodexRestartBindingSchema,
  );
  if (
    record === undefined ||
    record.created !== input.createdMs ||
    !matchesRestartBindingPid(record.pid, input)
  ) {
    return undefined;
  }
  const child = Bun.spawn(
    ["/bin/ps", "-p", String(record.pid), "-o", "lstart="],
    {
      stdout: "pipe",
      stderr: "ignore",
      timeout: 1000,
      windowsHide: true,
    },
  );
  const [start, exit] = await Promise.all([child.stdout.text(), child.exited]);
  return exit === 0 && start.trim() === record.start
    ? { sessionId: record.thread, rollout: record.transcript }
    : undefined;
}

async function findRollout(
  home: string,
  sessionId: string,
): Promise<string | undefined> {
  if (!/^[0-9a-f-]{36}$/iu.test(sessionId)) return undefined;
  const root = path.join(home, ".codex", "sessions");
  const matches = new Bun.Glob(`**/rollout-*-${sessionId}.jsonl`);
  let result: string | undefined;
  for await (const file of matches.scan({ cwd: root, absolute: true })) {
    if (result !== undefined) return undefined;
    result = file;
  }
  return result;
}

async function rolloutMatchesThread(
  filePath: string,
  sessionId: string,
): Promise<boolean> {
  const raw = await Bun.file(filePath).slice(0, MAX_HEADER_BYTES).text();
  const lineEnd = raw.indexOf("\n");
  if (lineEnd === -1) return false;
  const first = parseRecord(JSON.parse(raw.slice(0, lineEnd)));
  const payload = parseRecord(first?.["payload"]);
  return (
    first?.["type"] === "session_meta" &&
    (payload?.["id"] ?? payload?.["session_id"]) === sessionId
  );
}

function applyRolloutLine(
  filePath: string,
  state: CodexUsageSummary,
  line: Buffer,
): void {
  const text = line.toString("utf8").trim();
  if (text.length === 0) return;
  try {
    applyCodexUsageEvent(state, JSON.parse(text), filePath);
  } catch {
    // A corrupt completed record could have carried billable usage.
    state.corruptLineSeen = true;
  }
}

async function scanRolloutTail(
  filePath: string,
  start: number,
  end: number,
  state: CodexUsageSummary,
): Promise<{ offset: number; caughtUp: boolean }> {
  if (start === end) return { offset: start, caughtUp: true };
  const stream = Bun.file(filePath).slice(start, end).stream();
  const pending: Buffer[] = [];
  let chunkStart = start;
  let offset = start;
  for await (const bytes of stream) {
    const chunk = Buffer.from(bytes);
    let cursor = 0;
    for (
      let newline = chunk.indexOf(10);
      newline >= 0;
      newline = chunk.indexOf(10, cursor)
    ) {
      const tail = chunk.subarray(cursor, newline);
      const line =
        pending.length === 0 ? tail : Buffer.concat([...pending, tail]);
      pending.length = 0;
      cursor = newline + 1;
      offset = chunkStart + cursor;
      applyRolloutLine(filePath, state, line);
      if (offset - start >= MAX_BYTES_PER_POLL && offset < end) {
        return { offset, caughtUp: false };
      }
    }
    if (cursor < chunk.length) pending.push(chunk.subarray(cursor));
    chunkStart += chunk.length;
  }
  return { offset, caughtUp: true };
}

function matchesCache(
  cached: z.infer<typeof CachedUsageSchema>,
  current: NonNullable<Awaited<ReturnType<typeof stat>>>,
  filePath: string,
  sessionId: string,
): boolean {
  return (
    cached.sessionId === sessionId &&
    cached.path === filePath &&
    cached.pricing === catalogFingerprint &&
    cached.dev === current.dev &&
    cached.ino === current.ino &&
    cached.offset <= cached.size &&
    (cached.size < current.size ||
      (cached.size === current.size && cached.modifiedMs === current.mtimeMs))
  );
}

async function readRollout(
  filePath: string,
  sessionId: string,
  cachePath: string,
): Promise<CodexUsageSummary | undefined> {
  if (!path.isAbsolute(filePath)) return undefined;
  const [current, cached] = await Promise.all([
    stat(filePath),
    readLocalJson(cachePath, CachedUsageSchema),
  ]);
  if (!current.isFile()) return undefined;
  const usableCache =
    cached !== undefined && matchesCache(cached, current, filePath, sessionId)
      ? cached
      : undefined;

  if (
    usableCache === undefined &&
    !(await rolloutMatchesThread(filePath, sessionId))
  ) {
    return undefined;
  }
  const offset = usableCache?.offset ?? 0;
  const state = usableCache?.state ?? CodexUsageSummarySchema.parse({});
  if (usableCache?.size === current.size && usableCache.caughtUp) return state;
  const scan = await scanRolloutTail(filePath, offset, current.size, state);

  // Any partial last line stays unread until the next append records its newline.
  await writePrivateJson(cachePath, {
    sessionId,
    path: filePath,
    pricing: catalogFingerprint,
    dev: current.dev,
    ino: current.ino,
    ...scan,
    size: current.size,
    modifiedMs: current.mtimeMs,
    state,
  }).catch(() => {
    // A cache write is optional; return the result already parsed.
  });
  return scan.caughtUp ? state : undefined;
}

export async function readCodexUsage(
  input: AgentUsageInput,
): Promise<Partial<AgentUsage>> {
  const binding =
    input.identity === undefined
      ? await readRestartBinding(input)
      : {
          sessionId: input.identity.sessionId,
          rollout: input.identity.sessionFile,
        };
  if (binding === undefined) return {};
  const { sessionId } = binding;
  try {
    const rollout =
      binding.rollout ?? (await findRollout(input.home, sessionId));
    if (rollout === undefined) return { sessionId };
    const state = await readRollout(
      rollout,
      sessionId,
      path.join(
        defaultAgentReporterPaths(input.home).root,
        "usage-cache",
        `${input.id}.codex.json`,
      ),
    );
    if (state === undefined) return { sessionId };
    const cost = state.tokenCount ?? state.tokenUsageRecord;
    return {
      sessionId,
      ...(state.model === undefined
        ? {}
        : { model: state.model, modelSource: "live" }),
      ...(state.effort === undefined
        ? {}
        : { effort: state.effort, effortSource: "live" }),
      ...(state.contextUsedPercent === undefined
        ? {}
        : { contextUsedPercent: state.contextUsedPercent }),
      ...(cost?.hasBillableUsage === true &&
      cost.costComplete &&
      !state.corruptLineSeen
        ? {
            costUsd: cost.costUsd,
            costKind: "api-equivalent",
            costScope: "session",
          }
        : {}),
      limits: state.limits,
    };
  } catch {
    // A just-created rollout may not exist yet.
    return { sessionId };
  }
}
