import { AsyncLocalStorage } from "node:async_hooks";
import type { Client } from "@temporalio/client";
import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";
import { withBoundedTemporalReadClient } from "#client";
import type { TemporalNamespace } from "#shared/infra/temporal-namespace.ts";

export type ScheduleRead = <T>(operation: () => Promise<T>) => Promise<T>;
export type ScheduleReadScope = {
  read: ScheduleRead;
  signal: AbortSignal;
  deadline: number;
};

/** One budget and eight read slots across every monitored namespace. */
export async function withScheduleReads<T>(
  operation: (scope: ScheduleReadScope) => Promise<T>,
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 45_000;
  const controller = new AbortController();
  const signal = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(timeoutMs),
    ...(options.signal === undefined ? [] : [options.signal]),
  ]);
  let active = 0;
  const waiting: (() => void)[] = [];
  const rejections = new Set<(reason: Error) => void>();
  const abortReason = (): Error => {
    const reason: unknown = signal.reason;
    return reason instanceof Error
      ? reason
      : new Error("Temporal schedule reads aborted", { cause: reason });
  };
  const abort = () => {
    waiting.length = 0;
    for (const reject of rejections) reject(abortReason());
    rejections.clear();
  };
  signal.addEventListener("abort", abort, { once: true });
  const read: ScheduleRead = <R>(readOperation: () => Promise<R>) => {
    signal.throwIfAborted();
    // Queued work may be released by the other namespace. Preserve the submitting
    // connection's RPC cancellation/deadline context instead of inheriting its slot.
    const runInContext = AsyncLocalStorage.snapshot();
    return new Promise<R>((resolve, reject) => {
      rejections.add(reject);
      const finish = () => {
        rejections.delete(reject);
        active -= 1;
        waiting.shift()?.();
      };
      const start = () => {
        if (signal.aborted) {
          rejections.delete(reject);
          reject(abortReason());
          return;
        }
        active += 1;
        void runInContext(async () => {
          try {
            resolve(await readOperation());
          } catch (error: unknown) {
            reject(
              error instanceof Error
                ? error
                : new Error("Temporal schedule read failed", { cause: error }),
            );
          } finally {
            finish();
          }
        });
      };
      if (active < 8) start();
      else waiting.push(start);
    });
  };
  try {
    signal.throwIfAborted();
    const result = await operation({
      read,
      signal,
      deadline: Date.now() + timeoutMs,
    });
    signal.throwIfAborted();
    return result;
  } finally {
    controller.abort();
    signal.removeEventListener("abort", abort);
  }
}

/**
 * Run a scoped read against a Temporal namespace using an injected client (for
 * unit tests) or a short-lived isolated read client bounded by the read scope.
 */
export async function withScopedTemporalRead<T>(input: {
  namespace: TemporalNamespace;
  signal?: AbortSignal | undefined;
  getClient?: (() => Promise<Client>) | undefined;
  operation: (client: Client) => Promise<T>;
}): Promise<T> {
  return await withScheduleReads(
    async (scope) => {
      const readWithClient = async (client: Client): Promise<T> =>
        await client.connection.withAbortSignal(scope.signal, () =>
          client.connection.withDeadline(scope.deadline, () =>
            input.operation(client),
          ),
        );
      if (input.getClient !== undefined) {
        const client = await scope.read(input.getClient);
        return await scope.read(() => readWithClient(client));
      }
      return await scope.read(() =>
        withBoundedTemporalReadClient(
          input.namespace,
          Math.max(1, scope.deadline - Date.now()),
          readWithClient,
        ),
      );
    },
    input.signal === undefined ? {} : { signal: input.signal },
  );
}

/** Trusts the projected Kubernetes service-account CA and bounds every call. */
export function createServiceAccountFetch(
  serviceAccountDir: string,
  fallbackTimeoutMs = 30_000,
): Fetch {
  return async (input, init) => {
    const ca = await Bun.file(`${serviceAccountDir}/ca.crt`).text();
    const signal = init?.signal ?? AbortSignal.timeout(fallbackTimeoutMs);
    return await fetch(input, { ...init, signal, tls: { ca } });
  };
}
