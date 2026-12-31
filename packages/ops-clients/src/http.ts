import type { z } from "zod";

/** The `fetch` shape the clients need; injectable for tests. */
export type Fetch = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>;

/** An upstream answered, but not with what the contract promised. */
export class UpstreamError extends Error {
  constructor(
    readonly upstream: string,
    message: string,
    readonly status?: number,
  ) {
    super(`${upstream}: ${message}`);
    this.name = "UpstreamError";
  }
}

export type JsonRequest = {
  upstream: string;
  url: string | URL;
  init?: RequestInit;
  timeoutMs?: number;
  signal?: AbortSignal;
};

const DEFAULT_TIMEOUT_MS = 15_000;

function combineSignals(
  timeoutMs: number,
  signal: AbortSignal | undefined,
): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal === undefined ? timeout : AbortSignal.any([timeout, signal]);
}

/**
 * Fetch JSON and validate it. Non-2xx responses and schema mismatches both
 * throw `UpstreamError` with a bounded, body-free message so callers can
 * surface it without leaking upstream payloads.
 */
export async function fetchJson<T extends z.ZodType>(
  fetchImpl: Fetch,
  request: JsonRequest,
  schema: T,
): Promise<z.infer<T>> {
  const response = await fetchImpl(request.url, {
    ...request.init,
    signal: combineSignals(
      request.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      request.signal,
    ),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new UpstreamError(
      request.upstream,
      `HTTP ${String(response.status)}`,
      response.status,
    );
  }
  const body: unknown = await response.json();
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const paths = parsed.error.issues
      .slice(0, 3)
      .map((issue) => issue.path.join(".") || "(root)")
      .join(", ");
    throw new UpstreamError(
      request.upstream,
      `response did not match schema at ${paths}`,
    );
  }
  return parsed.data;
}

export function bearer(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

/** Validate an HTTP(S) service base URL without credentials, query, or fragment. */
export function serviceBaseUrl(serviceName: string, value: string): string {
  const url = new URL(value);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== "" ||
    value.includes("?") ||
    value.includes("#")
  ) {
    throw new Error(
      `${serviceName} requires an HTTP(S) base URL without credentials, query or fragment`,
    );
  }
  return url.toString().replace(/\/$/u, "");
}

/** Read response text, discarding the body if it exceeds the byte limit. */
export async function readTextWithByteLimit(
  response: Response,
  maxBytes: number,
): Promise<string | undefined> {
  const lengthHeader = response.headers.get("content-length");
  if (lengthHeader !== null && Number(lengthHeader) > maxBytes) {
    await response.body?.cancel();
    return undefined;
  }
  if (response.body === null) return "";

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return text + decoder.decode();
      const value: unknown = chunk.value;
      if (!(value instanceof Uint8Array)) {
        throw new TypeError("Expected a binary response chunk");
      }
      bytes += value.byteLength;
      if (bytes > maxBytes) return undefined;
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => false);
    reader.releaseLock();
  }
}

type TrpcRequestInit = Omit<RequestInit, "signal"> & {
  signal?: AbortSignal | null | undefined;
};

/**
 * Wrap `fetch` for `@trpc/client` `httpLink`, enforcing a timeout and turning
 * non-2xx HTTP responses into body-free `UpstreamError`s.
 */
export function createTrpcFetch(
  upstream: string,
  fetchImpl: Fetch = fetch,
  timeoutMs = 20_000,
) {
  return async (input: string | URL, init?: TrpcRequestInit) => {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal =
      init?.signal === undefined || init.signal === null
        ? timeoutSignal
        : AbortSignal.any([init.signal, timeoutSignal]);
    const response = await fetchImpl(input, {
      ...init,
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new UpstreamError(
        upstream,
        `HTTP ${String(response.status)}`,
        response.status,
      );
    }
    return trpcHttpResponse(response);
  };
}

/** Expose only the response surface used by non-streaming tRPC links. */
export function trpcHttpResponse(response: Response) {
  return {
    status: response.status,
    ok: response.ok,
    headers: response.headers,
    json: (): Promise<unknown> => response.json(),
    text: () => response.text(),
    body: null,
  };
}
