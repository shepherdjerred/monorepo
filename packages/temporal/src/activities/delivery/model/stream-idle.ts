import { z } from "zod";
import type { DeploymentDetail } from "@shepherdjerred/delivery/contract";
import { deliveryOperationId } from "#lib/delivery/selection.ts";
import { recordStage, stageOf } from "./stages.ts";

/**
 * Streambot's metrics Service; the reviewed target is fixed, and the Delivery
 * worker's NetworkPolicy allows exactly this port.
 */
export const STREAMBOT_BUSY_URL =
  "http://streambot-metrics.media.svc.cluster.local:9466/busy";
const READ_TIMEOUT_MS = 10_000;

/** Streambot's `GET /busy` answer: voice rooms with playback under way. */
const BusySchema = z.strictObject({ active: z.number().int().nonnegative() });

/**
 * What one read of `/busy` proved. `absent` means nothing can be streaming:
 * the Service does not resolve, or it has no ready Pod and kube-proxy refuses
 * the connection. `unanswered` proves nothing either way.
 */
export type BusyReading =
  | { kind: "absent"; reason: string }
  | { kind: "answered"; active: number }
  | { kind: "unanswered"; reason: string };

export type StreamIdleEffects = {
  record: typeof recordStage;
  busy: () => Promise<BusyReading>;
  now: () => number;
};

/** A name that does not resolve: the Service is gone. */
const ABSENT_SERVICE_CODES = new Set(["ENOTFOUND"]);
/** Bun and Node spellings of a refused connection: no ready Pod behind the Service. */
const NO_READY_POD_CODES = new Set(["ECONNREFUSED", "ConnectionRefused"]);

const CodedErrorSchema = z.object({ code: z.string() });

function transportReading(error: unknown): BusyReading {
  const coded = CodedErrorSchema.safeParse(error);
  const code = coded.success ? coded.data.code : undefined;
  if (code !== undefined && ABSENT_SERVICE_CODES.has(code))
    return {
      kind: "absent",
      reason: "the streambot-metrics Service is absent",
    };
  if (code !== undefined && NO_READY_POD_CODES.has(code))
    return { kind: "absent", reason: "no Streambot Pod is ready" };
  const detail = error instanceof Error ? error.message : String(error);
  return {
    kind: "unanswered",
    reason: `Streambot did not answer /busy (${code ?? detail})`,
  };
}

/**
 * Reads `/busy` once. A transport failure that proves no Pod can be streaming
 * reads as `absent`; any other failure or a non-200 status is `unanswered`.
 * A 200 whose body is not `{ active }` breaks the contract and throws.
 */
export async function readStreambotBusy(
  request: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<BusyReading> {
  let response: Response;
  try {
    response = await request(STREAMBOT_BUSY_URL, {
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    });
  } catch (error) {
    return transportReading(error);
  }
  if (response.status !== 200) {
    await response.body?.cancel();
    return {
      kind: "unanswered",
      reason: `Streambot answered /busy with HTTP ${String(response.status)}`,
    };
  }
  const text = await response.text();
  const parsed = z
    .string()
    .transform((body, context): unknown => {
      try {
        return JSON.parse(body);
      } catch {
        context.addIssue({ code: "custom", message: "not JSON" });
        return z.NEVER;
      }
    })
    .pipe(BusySchema)
    .safeParse(text);
  if (!parsed.success)
    throw new Error(
      `Streambot answered /busy with an unknown body: ${text.slice(0, 200)}`,
    );
  return { kind: "answered", active: parsed.data.active };
}

const external: StreamIdleEffects = {
  record: recordStage,
  busy: async () => await readStreambotBusy(),
  now: () => Date.now(),
};

/** `180` → `3h`, `90` → `1h30m`, `45` → `45m`. */
export function formatMinutes(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${String(rest)}m`;
  return rest === 0 ? `${String(hours)}h` : `${String(hours)}h${String(rest)}m`;
}

/**
 * The stream-idle gate. The sync that follows restarts Streambot, so the step
 * waits while any voice room has playback under way. An absent Service or no
 * ready Pod is idle. While rooms play, or `/busy` does not answer, the running
 * stage names why and the executor asks again on its next tick.
 *
 * The hold is bounded: once the gate's stage has been running for the
 * recipe's `holdLimitMinutes`, the step succeeds anyway, because Streambot
 * resumes interrupted sessions at their position after a restart. The stage's
 * `startedAt` is written once by the Delivery API when the stage is first
 * recorded, so the elapsed hold survives worker restarts and Workflow replays
 * and needs no Workflow clock.
 */
export async function runStreamIdleStep(
  current: DeploymentDetail,
  key: string,
  holdLimitMinutes: number,
  effects: StreamIdleEffects = external,
): Promise<{ waiting: boolean }> {
  const operationId = deliveryOperationId(
    `${current.deployment.id}:stream-idle`,
  );
  const stage = stageOf(current, key);
  let heldMinutes = 0;
  if (stage === undefined)
    await effects.record(current, key, "running", { operationId });
  else if (stage.startedAt === null)
    throw new Error(`Stage ${key} is running without a recorded start`);
  else
    heldMinutes = Math.max(
      0,
      Math.floor((effects.now() - Date.parse(stage.startedAt)) / 60_000),
    );
  const limit = formatMinutes(holdLimitMinutes);
  const reading = await effects.busy();
  const succeed = async (summary: Record<string, unknown>, message: string) => {
    await effects.record(current, key, "succeeded", {
      operationId,
      message: `${key}: ${message}`,
      evidence: [
        {
          kind: "runtime",
          operationId,
          summary: JSON.stringify({ adapter: "stream-idle", ...summary }),
        },
      ],
    });
    return { waiting: false };
  };
  if (reading.kind === "absent")
    return await succeed(
      { streambot: "absent", reason: reading.reason, active: 0 },
      `idle: ${reading.reason}`,
    );
  if (reading.kind === "answered" && reading.active === 0)
    return await succeed({ streambot: "serving", active: 0 }, "idle");
  const active = reading.kind === "answered" ? reading.active : null;
  if (heldMinutes >= holdLimitMinutes)
    return await succeed(
      { streambot: "capped", active, heldMinutes, holdLimitMinutes },
      `proceeding after ${limit} cap; sessions resume`,
    );
  const reason =
    reading.kind === "answered"
      ? `waiting for ${String(reading.active)} active stream(s) to finish`
      : reading.reason;
  await effects.record(current, key, "running", {
    operationId,
    message: `${key}: ${reason} (held ${formatMinutes(heldMinutes)} of ${limit})`,
  });
  return { waiting: true };
}
