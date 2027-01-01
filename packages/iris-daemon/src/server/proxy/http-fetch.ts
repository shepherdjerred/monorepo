export async function fetchWithTimeout<T>(
  url: string,
  options: {
    readonly timeoutMs: number;
    readonly headers?: Record<string, string>;
    readonly redirect?: "follow" | "error" | "manual";
  },
  parseResponse: (res: Response) => Promise<T | null>,
): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, options.timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      ...(options.redirect === undefined ? {} : { redirect: options.redirect }),
      ...(options.headers === undefined ? {} : { headers: options.headers }),
    });
    if (!res.ok) return null;
    return await parseResponse(res);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function fetchBoundedBytes(
  url: string,
  options: {
    readonly timeoutMs: number;
    readonly maxBytes: number;
    readonly headers?: Record<string, string>;
    readonly isAllowedContentType: (baseType: string) => boolean;
  },
): Promise<{
  readonly bytes: Uint8Array;
  readonly contentType: string;
} | null> {
  return fetchWithTimeout(
    url,
    {
      timeoutMs: options.timeoutMs,
      redirect: "follow",
      ...(options.headers === undefined ? {} : { headers: options.headers }),
    },
    async (res) => {
      const rawType = (res.headers.get("content-type") ?? "").toLowerCase();
      const baseType = rawType.split(";")[0]?.trim() ?? "";
      if (!options.isAllowedContentType(baseType)) return null;
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.byteLength === 0 || bytes.byteLength > options.maxBytes) {
        return null;
      }
      return { bytes, contentType: baseType };
    },
  );
}
