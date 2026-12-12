import { z } from "zod";
import { setTimeout as delayTimer } from "node:timers/promises";
import {
  catchupTimestampMicros,
  type CatchupRange,
} from "./posthog-catchup.ts";
import type { FetchLike } from "./posthog-catchup-fetch.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const CreatedSchema = z.object({ id: z.string().regex(UUID) });
const StatusSchema = z.object({ status: z.string() });
const MAX_INTERVAL_US = 7n * 24n * 60n * 60n * 1_000_000n;

/** Create one unfiltered events export. An indeterminate POST must not be retried blindly. */
export async function createControlledPosthogExport(options: {
  readonly projectId: number;
  readonly apiKey: string;
  readonly range: CatchupRange;
  readonly fetchFn?: FetchLike;
  readonly signal: AbortSignal;
}): Promise<string> {
  const { projectId, apiKey, range, signal } = options;
  const start = catchupTimestampMicros(range.start);
  const end = catchupTimestampMicros(range.end);
  if (
    !Number.isSafeInteger(projectId) ||
    projectId <= 0 ||
    apiKey.trim() === "" ||
    start < 0n ||
    start >= end ||
    end - start > MAX_INTERVAL_US ||
    end > BigInt(Date.now()) * 1000n
  )
    throw new Error("invalid controlled export request");
  let response: Response;
  try {
    response = await (options.fetchFn ?? fetch)(
      `https://us.posthog.com/api/projects/${String(projectId)}/file_download_batch_exports/`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "events",
          file: { format: "JSONLines", compression: "gzip" },
          data_interval_start: range.start,
          data_interval_end: range.end,
        }),
        redirect: "error",
        signal,
      },
    );
  } catch {
    throw new Error(
      "export creation outcome unknown; inspect PostHog before retrying",
    );
  }
  if (response.status !== 202)
    throw new Error(
      `export creation returned HTTP ${String(response.status)}; inspect PostHog before retrying`,
    );
  try {
    return CreatedSchema.parse(await response.json()).id;
  } catch {
    throw new Error(
      "invalid export creation response; inspect PostHog before retrying",
    );
  }
}

/** Wait for status evidence; a completed status does not attest the request scope. */
export async function waitForControlledPosthogExport(options: {
  readonly projectId: number;
  readonly runId: string;
  readonly apiKey: string;
  readonly fetchFn?: FetchLike;
  readonly signal: AbortSignal;
  readonly delay?: (signal: AbortSignal) => Promise<void>;
}): Promise<void> {
  const { projectId, runId, apiKey, signal } = options;
  if (
    !Number.isSafeInteger(projectId) ||
    projectId <= 0 ||
    !UUID.test(runId) ||
    apiKey.trim() === ""
  )
    throw new Error("invalid export status request");
  const delay =
    options.delay ??
    ((abortSignal: AbortSignal) =>
      delayTimer(2000, undefined, { signal: abortSignal }));
  for (;;) {
    let response: Response;
    try {
      response = await (options.fetchFn ?? fetch)(
        `https://us.posthog.com/api/projects/${String(projectId)}/file_download_batch_exports/${runId}/`,
        {
          headers: { Authorization: `Bearer ${apiKey}` },
          redirect: "error",
          signal,
        },
      );
    } catch {
      throw new Error("export status request failed");
    }
    if (!response.ok)
      throw new Error(
        `export status request failed with HTTP ${String(response.status)}`,
      );
    let status: string;
    try {
      status = StatusSchema.parse(await response.json()).status;
    } catch {
      throw new Error("invalid export status response");
    }
    if (status === "Completed") return;
    if (status !== "Starting" && status !== "Running")
      throw new Error("export did not complete successfully");
    await delay(signal);
  }
}
