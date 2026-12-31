import { captureException, flush } from "@sentry/browser";

type FailedRequest = {
  readonly kind: "query" | "mutation" | "sync";
  /** What was asked for, such as TanStack Query's `queryHash`. */
  readonly key: string;
};

const RELOADED_RELEASES_KEY = "errors:reloaded-releases";
const FLUSH_TIMEOUT_MS = 2000;

function property(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null
    ? Reflect.get(value, name)
    : undefined;
}

/** The status of a failed call from tRPC, or from a client with its own error. */
function httpStatus(error: unknown): number | undefined {
  const candidates = [
    property(property(error, "data"), "httpStatus"),
    property(error, "status"),
    property(property(property(error, "meta"), "response"), "status"),
  ];
  return candidates.find((candidate) => typeof candidate === "number");
}

function wasCancelled(error: unknown): boolean {
  let current = error;
  for (let depth = 0; depth < 8 && current instanceof Error; depth += 1) {
    if (current.name === "AbortError" || current.name === "CancelledError")
      return true;
    current = current.cause;
  }
  return false;
}

/**
 * Report a request that failed for a reason the page did not expect. A refusal
 * (4xx), a cancelled request and a reader who is offline are normal, and one
 * key is reported once per page load, however often it is polled.
 */
export function createFailedRequestReporter(
  isExpected: (error: unknown) => boolean = () => false,
): (error: unknown, request: FailedRequest) => void {
  const reported = new Set<string>();
  return (error, { kind, key }) => {
    const status = httpStatus(error);
    if (status !== undefined && status >= 400 && status < 500) return;
    if (!navigator.onLine || wasCancelled(error) || isExpected(error)) return;
    const id = `${kind}:${key}`;
    if (reported.has(id)) return;
    reported.add(id);
    captureException(error, {
      tags: {
        failed_request: kind,
        ...(status === undefined ? {} : { http_status: status }),
      },
      contexts: { failed_request: { kind, key, status } },
    });
  };
}

/**
 * `onError` handlers for TanStack Query's caches: `new QueryCache(on.query)`
 * and `new MutationCache(on.mutation)`. They run after the retries.
 */
export function failedRequestHandlers(
  report: ReturnType<typeof createFailedRequestReporter>,
) {
  return {
    query: {
      onError(error: Error, query: { readonly queryHash: string }): void {
        report(error, { kind: "query", key: query.queryHash });
      },
    },
    mutation: {
      onError(
        error: Error,
        _variables: unknown,
        _onMutateResult: unknown,
        mutation: {
          readonly options: { readonly mutationKey?: readonly unknown[] };
        },
      ): void {
        const { mutationKey } = mutation.options;
        const key =
          mutationKey === undefined
            ? error.message
            : JSON.stringify(mutationKey);
        report(error, { kind: "mutation", key });
      },
    },
  };
}

/** Allow one reload per release and tab. Without storage there is no guard. */
function claimReload(release: string): boolean {
  try {
    const stored: unknown = JSON.parse(
      sessionStorage.getItem(RELOADED_RELEASES_KEY) ?? "[]",
    );
    const releases = Array.isArray(stored) ? stored.map(String) : [];
    if (releases.includes(release)) return false;
    sessionStorage.setItem(
      RELOADED_RELEASES_KEY,
      JSON.stringify([...releases, release]),
    );
    return true;
  } catch {
    return false;
  }
}

function hasUnsentText(): boolean {
  return [...document.querySelectorAll("textarea")].some(
    ({ value }) => value !== "",
  );
}

/**
 * After a deploy, an open page asks for chunks that no longer exist. Report
 * it, then reload once to get the new page. Text being written is never lost:
 * that page keeps its own error message instead.
 */
export function recoverFromStalePage(
  release: unknown,
  reload: () => void = () => {
    location.reload();
  },
): void {
  let reloading = false;
  async function recover(event: Event): Promise<void> {
    if (reloading || !navigator.onLine) return;
    reloading = !hasUnsentText() && claimReload(String(release));
    captureException(
      property(event, "payload") ?? new Error("A page chunk failed to load"),
      { tags: { stale_page: reloading ? "reloaded" : "kept" } },
    );
    if (!reloading) return;
    await flush(FLUSH_TIMEOUT_MS);
    reload();
  }
  globalThis.addEventListener("vite:preloadError", (event) => {
    void recover(event);
  });
}
