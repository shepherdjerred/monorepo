import type { FetchLike } from "./client.ts";

export type RecordedRegistryRequest = {
  readonly url: string;
  readonly authorization: string | null;
  readonly body: unknown;
};

function requestUrl(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.toString() : input.url;
}

/**
 * Creates a lightweight recording `fetch` stub for testing best-effort
 * `AgentsRegistryClient` reporters without spinning up an HTTP server.
 */
export function createRecordedRegistryFetch(status = 200): {
  readonly requests: RecordedRegistryRequest[];
  readonly fetch: FetchLike;
} {
  const requests: RecordedRegistryRequest[] = [];
  const fetch: FetchLike = (input, init) => {
    const headers = new Headers(init?.headers);
    const rawBody = typeof init?.body === "string" ? init.body : "";
    requests.push({
      url: requestUrl(input),
      authorization: headers.get("authorization"),
      body: rawBody.length > 0 ? (JSON.parse(rawBody) as unknown) : undefined,
    });
    return Promise.resolve(
      Response.json({ result: { data: { ok: true } } }, { status }),
    );
  };
  return { requests, fetch };
}

/** Flushes queued fire-and-forget promises used by best-effort reporters. */
export async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}
