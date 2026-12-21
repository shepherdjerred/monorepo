import { setTimeout as pause } from "node:timers/promises";
import {
  MergeErrorSchema,
  MergeIdSchema,
  MergeListSchema,
  MergeMutationSchema,
  MergeStatusSchema,
  MergeTimingSchema,
  MergeSubmissionSchema,
  type MergeMutation,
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

/** Operator requests use Hub's trusted ingress. Worker credentials never transit this client. */
export class MergeClient {
  readonly root: string;
  constructor(
    base: string,
    private readonly request: Request = fetch,
  ) {
    this.root = `${hubBaseUrl(base)}/api/merge/v1`;
  }
  async #read<T>(
    path: string,
    schema: z.ZodType<T>,
    signal: AbortSignal,
    body?: MergeSubmission | MergeMutation,
  ): Promise<T> {
    const url = this.root + path;
    const headers = new Headers({ Origin: new URL(url).origin });
    if (body !== undefined) headers.set("Content-Type", "application/json");
    let response: Response;
    try {
      response = await this.request(url, {
        redirect: "error",
        headers,
        signal: AbortSignal.any([signal, AbortSignal.timeout(45_000)]),
        ...(body === undefined
          ? {}
          : { method: "POST", body: JSON.stringify(body) }),
      });
    } catch {
      signal.throwIfAborted();
      throw new TemporaryDisconnect("Lost connection to Hub");
    }
    if ([502, 503, 504].includes(response.status))
      throw new TemporaryDisconnect(
        `Hub is unavailable (${String(response.status)})`,
      );
    const data: unknown = await response.json();
    if (!response.ok) {
      const error = MergeErrorSchema.safeParse(data);
      const detail = error.success
        ? sanitizeText(error.data.error).slice(0, 500)
        : "Unexpected response";
      throw new Error(
        `Merge request failed (${String(response.status)}): ${detail}`,
      );
    }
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
  } = options;
  for (let failures = 0; ; failures++) {
    signal.throwIfAborted();
    try {
      return await client.status(id, signal, after);
    } catch (error) {
      if (
        !(error instanceof TemporaryDisconnect) ||
        failures >= MAX_WAIT_RETRIES
      )
        throw error;
      await pause(backoffMs(failures), undefined, { signal });
    }
  }
}
