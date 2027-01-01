export type HookNetworkEntry = {
  id: string;
  timestamp: string;
  url: string;
  method: string;
  statusCode: number | null;
  statusText?: string;
  type: string;
  durationMs?: number;
  error?: string;
  failed: boolean;
  responseSnippet?: string;
  source: "fetch" | "xhr";
};

export type HookNetworkBuffers = {
  readonly pushNetwork: (entry: HookNetworkEntry) => void;
  readonly nextSeq: () => number;
};

const MAX_SNIPPET_CHARS = 2048;

function clampSnippet(value: string): string {
  return value.length <= MAX_SNIPPET_CHARS
    ? value
    : `${value.slice(0, MAX_SNIPPET_CHARS - 14)}… [truncated]`;
}

function isReadableErrorContentType(contentType: string | null): boolean {
  if (contentType === null) return false;
  const lower = contentType.toLowerCase();
  return (
    lower.includes("json") ||
    lower.startsWith("text/plain") ||
    lower.startsWith("text/csv")
  );
}

async function readErrorSnippet(
  response: Response,
): Promise<string | undefined> {
  if (!isReadableErrorContentType(response.headers.get("content-type"))) {
    return undefined;
  }
  try {
    const rawText = await response.clone().text();
    const text = rawText.trim();
    return text.length > 0 ? clampSnippet(text) : undefined;
  } catch {
    return undefined;
  }
}

function extractFetchUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

export function installFetchHook(buffers: HookNetworkBuffers): void {
  const nativeFetch = globalThis.fetch.bind(globalThis);
  const originalFetch = globalThis.fetch;

  const wrappedFetch = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const startedAt = performance.now();
    const timestamp = new Date().toISOString();
    const url = extractFetchUrl(input);
    const method = (
      init?.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    const id = `fetch-${String(buffers.nextSeq())}`;

    try {
      const response = await nativeFetch(input, init);
      if (!response.ok) {
        const snippet = await readErrorSnippet(response);
        const entry: HookNetworkEntry = {
          id,
          timestamp,
          url,
          method,
          statusCode: response.status,
          statusText: response.statusText,
          type: "fetch",
          durationMs: Math.round(performance.now() - startedAt),
          failed: true,
          ...(snippet === undefined ? {} : { responseSnippet: snippet }),
          source: "fetch",
        };
        buffers.pushNetwork(entry);
      }
      return response;
    } catch (error: unknown) {
      buffers.pushNetwork({
        id,
        timestamp,
        url,
        method,
        statusCode: null,
        type: "fetch",
        durationMs: Math.round(performance.now() - startedAt),
        failed: true,
        error: clampSnippet(
          error instanceof Error ? error.message : String(error),
        ).slice(0, 512),
        source: "fetch",
      });
      throw error;
    }
  };

  globalThis.fetch = Object.assign(wrappedFetch, originalFetch);
}

function readXhrSnippet(xhr: XMLHttpRequest): string | undefined {
  try {
    if (xhr.responseType !== "" && xhr.responseType !== "text") {
      return undefined;
    }
    if (!isReadableErrorContentType(xhr.getResponseHeader("content-type"))) {
      return undefined;
    }
    const text = xhr.responseText.trim();
    return text.length > 0 ? clampSnippet(text) : undefined;
  } catch {
    return undefined;
  }
}

export function installXhrHook(buffers: HookNetworkBuffers): void {
  const xhrProto = XMLHttpRequest.prototype;
  const rawOpen: unknown = Reflect.get(xhrProto, "open");
  const rawSend: unknown = Reflect.get(xhrProto, "send");
  if (typeof rawOpen !== "function" || typeof rawSend !== "function") return;

  const xhrMeta = new WeakMap<
    XMLHttpRequest,
    { method: string; url: string; startedAt: number; timestamp: string }
  >();

  xhrProto.open = function openProxy(
    this: XMLHttpRequest,
    ...args: [
      method: string,
      url: string | URL,
      async?: boolean,
      username?: string | null,
      password?: string | null,
    ]
  ): void {
    const [method, url] = args;
    xhrMeta.set(this, {
      method: method.toUpperCase(),
      url: String(url),
      startedAt: 0,
      timestamp: new Date().toISOString(),
    });
    Reflect.apply(rawOpen, this, args);
  };

  xhrProto.send = function sendProxy(
    this: XMLHttpRequest,
    body?: Document | XMLHttpRequestBodyInit | null,
  ): void {
    const meta = xhrMeta.get(this);
    if (meta !== undefined) {
      meta.startedAt = performance.now();
      meta.timestamp = new Date().toISOString();
      const recordXhr = (errorLabel?: string): void => {
        const failed =
          errorLabel !== undefined || this.status === 0 || this.status >= 400;
        if (!failed) return;
        const snippet = readXhrSnippet(this);
        buffers.pushNetwork({
          id: `xhr-${String(buffers.nextSeq())}`,
          timestamp: meta.timestamp,
          url: meta.url,
          method: meta.method,
          statusCode: this.status === 0 ? null : this.status,
          ...(this.statusText.length > 0
            ? { statusText: this.statusText }
            : {}),
          type: "xhr",
          durationMs: Math.round(performance.now() - meta.startedAt),
          failed: true,
          ...(errorLabel === undefined ? {} : { error: errorLabel }),
          ...(snippet === undefined ? {} : { responseSnippet: snippet }),
          source: "xhr",
        });
      };
      this.addEventListener("load", () => {
        recordXhr();
      });
      this.addEventListener("error", () => {
        recordXhr("Network error");
      });
      this.addEventListener("timeout", () => {
        recordXhr("Request timeout");
      });
    }
    Reflect.apply(rawSend, this, [body ?? null]);
  };
}
