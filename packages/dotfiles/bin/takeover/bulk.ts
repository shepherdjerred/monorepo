// Detached bulk session-takeover batch parser and serial executor.
// Runs each session takeover sequentially so Herdr layout-document edits and
// multi-tab indices never race, isolating per-session failures.
import { hostname } from "node:os";
import { takeOverSession } from "../herdr_takeover_core.ts";
import {
  fields,
  isCrossMachine,
  parseRequestValue,
  type MachineEnv,
  type Outcome,
  type Request,
  type Runtime,
  type Step,
} from "./request.ts";

export type TakeoverEvent = {
  ts: string;
  host: string;
  sourceTerminal: string | null;
  provider: string | null;
  machine: string | null;
  targetMachine: string | null;
  migrated: boolean | null;
  ok: boolean;
  step: Step | "request";
  ms: number;
  error: string | null;
  title: string | null;
  handoffPath: string | null;
  terminal: string | null;
  space: string | null;
  tab: string | null;
  splitTab: boolean | null;
  messageSent: string | null;
};

export const makeTakeoverEvent = (started: number): TakeoverEvent => ({
  ts: new Date(started).toISOString(),
  host: hostname(),
  sourceTerminal: null,
  provider: null,
  machine: null,
  targetMachine: null,
  migrated: null,
  ok: false,
  step: "request",
  ms: 0,
  error: null,
  title: null,
  handoffPath: null,
  terminal: null,
  space: null,
  tab: null,
  splitTab: null,
  messageSent: null,
});

export type BulkRequest = {
  readonly kind: "bulk";
  readonly staggerMs?: number;
  readonly requests: readonly Request[];
};

export type BulkItemResult = {
  readonly request: Request;
  readonly ok: boolean;
  readonly step: Step | "request";
  readonly outcome: Outcome | null;
  readonly error: string | null;
  readonly ms: number;
};

export type BulkOutcome = {
  readonly total: number;
  readonly succeeded: number;
  readonly failed: number;
  readonly results: readonly BulkItemResult[];
};

export function isBulkPayload(json: string): boolean {
  try {
    return fields(JSON.parse(json), "Payload").get("kind") === "bulk";
  } catch {
    return false;
  }
}

const MAX_STAGGER_MS = 60_000;

export function parseBulkRequest(json: string): BulkRequest {
  const b = fields(JSON.parse(json), "BulkRequest");
  if (b.get("kind") !== "bulk") {
    throw new TypeError(
      `BulkRequest kind must be "bulk", got ${JSON.stringify(b.get("kind"))}.`,
    );
  }
  const rawStagger = b.get("staggerMs");
  let staggerMs: number | undefined;
  if (rawStagger !== undefined) {
    if (
      typeof rawStagger !== "number" ||
      !Number.isSafeInteger(rawStagger) ||
      rawStagger < 0 ||
      rawStagger > MAX_STAGGER_MS
    ) {
      throw new TypeError(
        `BulkRequest staggerMs must be an integer between 0 and ${String(MAX_STAGGER_MS)}.`,
      );
    }
    staggerMs = rawStagger;
  }
  const rawRequests = b.get("requests");
  if (!Array.isArray(rawRequests) || rawRequests.length === 0) {
    throw new TypeError("BulkRequest requests must be a non-empty array.");
  }
  return {
    kind: "bulk",
    ...(staggerMs === undefined ? {} : { staggerMs }),
    requests: rawRequests.map((item) => parseRequestValue(item)),
  };
}

export type BulkExecutionOptions = {
  readonly sleep?: (ms: number) => Promise<void>;
};

export async function takeOverSessionsBulk(
  bulk: BulkRequest,
  rt: Runtime,
  onItemComplete?: (
    result: BulkItemResult,
    index: number,
    total: number,
  ) => void | Promise<void>,
  options: BulkExecutionOptions = {},
): Promise<BulkOutcome> {
  const sleep = options.sleep ?? ((ms: number) => Bun.sleep(ms));
  const staggerMs = bulk.staggerMs ?? 0;
  const envCache = new Map<string | null, Promise<MachineEnv>>();
  const cachedRt: Runtime = {
    ...rt,
    machineEnv(machine) {
      const cached = envCache.get(machine);
      if (cached !== undefined) return cached;
      const pending = rt.machineEnv(machine);
      envCache.set(machine, pending);
      return pending;
    },
  };
  const results: BulkItemResult[] = [];
  const total = bulk.requests.length;
  let succeeded = 0;
  let failed = 0;
  for (const [index, req] of bulk.requests.entries()) {
    const started = Date.now();
    let step: Step | "request" = "request";
    let itemOk = false;
    try {
      const outcome = await takeOverSession(req, cachedRt, (u) => {
        step = u.step;
      });
      succeeded++;
      itemOk = true;
      const item: BulkItemResult = {
        request: req,
        ok: true,
        step,
        outcome,
        error: null,
        ms: Date.now() - started,
      };
      results.push(item);
      await onItemComplete?.(item, index, total);
    } catch (error) {
      failed++;
      const message = error instanceof Error ? error.message : String(error);
      const item: BulkItemResult = {
        request: req,
        ok: false,
        step,
        outcome: null,
        error: message,
        ms: Date.now() - started,
      };
      results.push(item);
      await onItemComplete?.(item, index, total);
    }
    if (itemOk && staggerMs > 0 && index < total - 1) {
      await sleep(staggerMs);
    }
  }
  return { total, succeeded, failed, results };
}

export type BulkRunnerDeps = {
  readonly logTag: string;
  readonly createRuntime: () => Runtime;
  readonly saveFailed: (
    req: Request,
    step: Step | "request",
    error: string,
  ) => Promise<void>;
  readonly clearFailed: (terminal: string) => Promise<void>;
  readonly recordEvent: (
    event: TakeoverEvent,
    started: number,
  ) => Promise<void>;
  readonly reportOutcome: (options: {
    readonly ok: boolean;
    readonly error: string | null;
    readonly summary: string;
    readonly failureTitle: string;
  }) => Promise<void>;
};

export async function runBulkPayload(
  json: string,
  deps: BulkRunnerDeps,
): Promise<number> {
  const started = Date.now();
  try {
    const out = await takeOverSessionsBulk(
      parseBulkRequest(json),
      deps.createRuntime(),
      async (item) => {
        const itemStarted = Date.now() - item.ms;
        const event = makeTakeoverEvent(itemStarted);
        Object.assign(event, {
          sourceTerminal: item.request.terminal,
          provider: item.request.provider,
          machine: item.request.machine,
          targetMachine: item.request.targetMachine,
          migrated: isCrossMachine(item.request),
          splitTab: item.request.splitTab,
          step: item.step,
          ok: item.ok,
          error: item.error,
        });
        if (item.outcome === null) {
          try {
            await deps.saveFailed(
              item.request,
              item.step,
              item.error ?? "Unknown error",
            );
          } catch {
            // Best-effort preservation.
          }
        } else {
          Object.assign(event, {
            title: item.outcome.title,
            handoffPath: item.outcome.handoffPath,
            terminal: item.outcome.terminal,
            space: item.outcome.space,
            tab: item.outcome.tab,
            migrated: item.outcome.migrated,
            messageSent: item.outcome.messageSent,
          });
          try {
            await deps.clearFailed(item.request.terminal);
          } catch {
            // Missing already.
          }
        }
        await deps.recordEvent(event, itemStarted);
      },
    );
    const firstErr = out.results.find((r) => !r.ok)?.error ?? "unknown error";
    const ok = out.failed === 0;
    const summary = ok
      ? `${deps.logTag}: bulk ok; ${String(out.succeeded)}/${String(out.total)} transferred; ${String(Date.now() - started)} ms`
      : `${deps.logTag}: bulk partial failure; ${String(out.succeeded)}/${String(out.total)} succeeded, ${String(out.failed)} failed; first error: ${firstErr}`;
    await deps.reportOutcome({
      ok,
      error: ok
        ? null
        : `${String(out.succeeded)}/${String(out.total)} succeeded (${String(out.failed)} failed): ${firstErr}`,
      summary,
      failureTitle: "Bulk takeover had failures",
    });
    return ok ? 0 : 1;
  } catch (error) {
    const err = error instanceof Error ? error.message : String(error);
    const event = makeTakeoverEvent(started);
    event.error = err;
    await deps.recordEvent(event, started);
    await deps.reportOutcome({
      ok: false,
      error: err,
      summary: `${deps.logTag}: bulk FAILED at request; error: ${err}`,
      failureTitle: "Bulk takeover failed",
    });
    return 1;
  }
}
