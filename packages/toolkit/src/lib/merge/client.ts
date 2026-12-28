import { setTimeout as pause } from "node:timers/promises";
import {
  MergeErrorSchema,
  MergeIdSchema,
  MergeListSchema,
  MergeMutationSchema,
  MergePriorityReceiptSchema,
  MergePriorityRequestSchema,
  MergeStatusSchema,
  MergeTimingSchema,
  MergeSubmissionSchema,
  type MergeMutation,
  type MergePriorityRequest,
  type MergeStatus,
  type MergeSubmission,
} from "@shepherdjerred/ops-model/merge.ts";
import {
  MergeTrainListSchema,
  type MergeTrainList,
} from "@shepherdjerred/ops-model/merge-train.ts";
import type { z } from "zod";
import { sanitizeText } from "#lib/ci/redaction.ts";
import { hubBaseUrl } from "#lib/incidents/client.ts";

type Request = (url: string, init: RequestInit) => Promise<Response>;
class TemporaryDisconnect extends Error {}

const DEFAULT_REQUEST_TIMEOUT_MS = 25_000;
const TRANSIENT_STATUS_CODES = new Set([502, 503, 504]);
const TRANSIENT_NETWORK_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EPIPE",
  "EAI_AGAIN",
  "ENOTFOUND",
  "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
]);

function readErrorCode(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || !("code" in value)) {
    return undefined;
  }
  const code: unknown = Reflect.get(value, "code");
  return typeof code === "string" ? code : undefined;
}

function isTransientNetworkError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "TimeoutError") return true;
  const code = readErrorCode(error) ?? readErrorCode(error.cause);
  return code !== undefined && TRANSIENT_NETWORK_CODES.has(code);
}

function abortReasonError(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error("Request aborted");
}

async function ignoreRejection(
  promise: Promise<unknown> | undefined,
): Promise<void> {
  if (promise === undefined) return;
  try {
    await promise;
  } catch {
    // Intentionally ignored after timeout/abort cleanup.
  }
}

async function withAbortRace<T>(
  promise: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) {
    void ignoreRejection(promise);
    throw abortReasonError(signal);
  }
  const aborted = Promise.withResolvers<never>();
  const onAbort = () => {
    void ignoreRejection(promise);
    aborted.reject(abortReasonError(signal));
  };
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await Promise.race([promise, aborted.promise]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

async function readJsonPayload(
  response: Response,
  signal: AbortSignal,
  timeoutSignal: AbortSignal,
  requestSignal: AbortSignal,
): Promise<unknown> {
  try {
    return await withAbortRace(response.json(), requestSignal);
  } catch {
    signal.throwIfAborted();
    if (response.ok) {
      throw new TemporaryDisconnect(
        timeoutSignal.aborted
          ? "Hub response timed out"
          : "Lost connection to Hub",
      );
    }
    return null;
  }
}

function formatErrorResponse(response: Response, data: unknown): Error {
  const error = MergeErrorSchema.safeParse(data);
  const detail = error.success
    ? sanitizeText(error.data.error).slice(0, 500)
    : "Unexpected response";
  return new Error(
    `Merge request failed (${String(response.status)}): ${detail}`,
  );
}

export type MergeClientOptions = {
  requestTimeoutMs?: number;
};

/** Operator requests use Hub's trusted ingress. Worker credentials never transit this client. */
export class MergeClient {
  readonly root: string;
  private readonly requestTimeoutMs: number;
  constructor(
    base: string,
    private readonly request: Request = fetch,
    options: MergeClientOptions = {},
  ) {
    this.root = `${hubBaseUrl(base)}/api/merge/v1`;
    this.requestTimeoutMs =
      options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  }
  async #read<T>(
    path: string,
    schema: z.ZodType<T>,
    signal: AbortSignal,
    body?: MergeSubmission | MergeMutation | MergePriorityRequest,
  ): Promise<T> {
    const url = this.root + path;
    const headers = new Headers({ Origin: new URL(url).origin });
    if (body !== undefined) headers.set("Content-Type", "application/json");
    const timeoutSignal = AbortSignal.timeout(this.requestTimeoutMs);
    const requestSignal = AbortSignal.any([signal, timeoutSignal]);
    let response: Response;
    try {
      response = await withAbortRace(
        this.request(url, {
          redirect: "error",
          headers,
          signal: requestSignal,
          ...(body === undefined
            ? {}
            : { method: "POST", body: JSON.stringify(body) }),
        }),
        requestSignal,
      );
    } catch {
      signal.throwIfAborted();
      throw new TemporaryDisconnect(
        timeoutSignal.aborted
          ? "Hub request timed out"
          : "Lost connection to Hub",
      );
    }
    if (TRANSIENT_STATUS_CODES.has(response.status)) {
      void ignoreRejection(response.body?.cancel());
      throw new TemporaryDisconnect(
        `Hub is unavailable (${String(response.status)})`,
      );
    }
    const data = await readJsonPayload(
      response,
      signal,
      timeoutSignal,
      requestSignal,
    );
    if (!response.ok) throw formatErrorResponse(response, data);
    const parsed = schema.safeParse(data);
    if (!parsed.success) throw new Error("Invalid Merge response");
    return parsed.data;
  }

  submit(request: MergeSubmission, signal: AbortSignal) {
    return this.#read(
      "",
      MergeStatusSchema,
      signal,
      MergeSubmissionSchema.parse(request),
    );
  }
  list(needsAction: boolean, signal: AbortSignal) {
    return this.#read(
      needsAction ? "?needsAction=true" : "",
      MergeListSchema,
      signal,
    );
  }
  trains(signal: AbortSignal): Promise<MergeTrainList> {
    return this.#read("/trains", MergeTrainListSchema, signal);
  }
  async status(
    id: string,
    signal: AbortSignal,
    after?: number,
  ): Promise<MergeStatus> {
    const suffix = after === undefined ? "" : `?after=${String(after)}`;
    const result = await this.#read(
      `/${MergeIdSchema.parse(id)}${suffix}`,
      MergeStatusSchema,
      signal,
    );
    if (result.id !== id) throw new Error("Unexpected Merge batch identity");
    return result;
  }
  async timing(id: string, signal: AbortSignal) {
    const value = await this.#read(
      `/${MergeIdSchema.parse(id)}/timing`,
      MergeTimingSchema,
      signal,
    );
    if (value.id !== id) throw new Error("Unexpected Merge batch identity");
    return value;
  }
  async prioritize(
    id: string,
    input: MergePriorityRequest,
    signal: AbortSignal,
  ) {
    const receipt = await this.#read(
      `/${MergeIdSchema.parse(id)}/prioritize`,
      MergePriorityReceiptSchema,
      signal,
      MergePriorityRequestSchema.parse(input),
    );
    if (
      receipt.id !== id ||
      receipt.attempt !== input.expectedAttempt ||
      receipt.requestId !== input.requestId
    )
      throw new Error("Unexpected Merge priority receipt identity");
    return receipt;
  }
  async mutate(
    id: string,
    action: "retry" | "cancel",
    input: MergeMutation,
    signal: AbortSignal,
  ) {
    const result = await this.#read(
      `/${MergeIdSchema.parse(id)}/${action}`,
      MergeStatusSchema,
      signal,
      MergeMutationSchema.parse(input),
    );
    if (result.id !== id) throw new Error("Unexpected Merge batch identity");
    return result;
  }
}

export type WaitForMergeOptions = {
  client: Pick<MergeClient, "status">;
  id: string;
  after: number;
  signal: AbortSignal;
  backoffMs?: (failures: number) => number;
  pollTimeoutMs?: number;
  maxRetries?: number;
};

const MAX_WAIT_RETRIES = 12;
const defaultWaitBackoffMs = (failures: number) =>
  Math.min(10_000, 500 * 2 ** failures);

export async function waitForMergeWithOptions(
  options: WaitForMergeOptions,
): Promise<MergeStatus> {
  for (;;) {
    const item = await waitSnapshot(options);
    if (item.terminal || (item.needsAction && item.attempt > options.after))
      return item;
  }
}

/** Every wait is a read. No waiter owns a lease, consumes an event, or starts a repair. */
export function waitForMerge(
  client: Pick<MergeClient, "status">,
  id: string,
  after: number,
  signal: AbortSignal,
): Promise<MergeStatus> {
  return waitForMergeWithOptions({ client, id, after, signal });
}

async function waitSnapshot(options: WaitForMergeOptions) {
  const {
    client,
    id,
    after,
    signal,
    backoffMs = defaultWaitBackoffMs,
    pollTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    maxRetries = MAX_WAIT_RETRIES,
  } = options;
  for (let failures = 0; ; failures++) {
    signal.throwIfAborted();
    const pollTimeout = AbortSignal.timeout(pollTimeoutMs);
    const pollSignal = AbortSignal.any([signal, pollTimeout]);
    try {
      return await withAbortRace(
        client.status(id, pollSignal, after),
        pollSignal,
      );
    } catch (error) {
      signal.throwIfAborted();
      const retryable =
        error instanceof TemporaryDisconnect ||
        pollTimeout.aborted ||
        isTransientNetworkError(error);
      if (!retryable || failures >= maxRetries) throw error;
      await pause(backoffMs(failures), undefined, { signal });
    }
  }
}
