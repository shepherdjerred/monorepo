import { rewriteUrlOrigin } from "./html.ts";

export const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export type UrlCheckOutcome = {
  ok: boolean;
  status: number | null;
  hops: number;
  redirectChain: string[];
  detail: string;
};

export async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = Array.from<R>({ length: items.length });
  const limit = Math.max(1, Math.min(concurrency, items.length || 1));
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (nextIndex < items.length) {
      const current = nextIndex;
      nextIndex += 1;
      const item = items[current];
      if (item !== undefined) {
        results[current] = await worker(item, current);
      }
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return results;
}

export function resolveCheckUrl(params: {
  resolvedUrl: string;
  rewriteOrigin: string | null;
  discoveredSiteOrigin: string | null;
}): string {
  if (params.rewriteOrigin === null) {
    return params.resolvedUrl;
  }
  if (
    params.discoveredSiteOrigin !== null &&
    params.resolvedUrl.startsWith(params.discoveredSiteOrigin)
  ) {
    return rewriteUrlOrigin(params.resolvedUrl, params.rewriteOrigin);
  }
  return params.resolvedUrl;
}

async function headOrGet(
  url: string,
  fetchImpl: typeof fetch,
  redirect: "follow" | "manual",
): Promise<Response> {
  const head = await fetchImpl(url, { method: "HEAD", redirect });
  return head.status === 405 || head.status === 501
    ? fetchImpl(url, { method: "GET", redirect })
    : head;
}

/** Verify a URL via HEAD (falling back to GET on 405/501) while counting redirect hops. */
export async function checkUrlWithRedirects(
  url: string,
  fetchImpl: typeof fetch,
): Promise<UrlCheckOutcome> {
  const redirectChain: string[] = [];
  let currentUrl = url;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    let response: Response;
    try {
      response = await headOrGet(currentUrl, fetchImpl, "manual");
    } catch (error) {
      return {
        ok: false,
        status: null,
        hops: redirectChain.length,
        redirectChain,
        detail: error instanceof Error ? error.message : String(error),
      };
    }

    const location = response.headers.get("location");
    if (
      location !== null &&
      location.length > 0 &&
      hop < MAX_REDIRECTS &&
      REDIRECT_STATUSES.has(response.status)
    ) {
      const nextUrl = new URL(location, currentUrl).toString();
      redirectChain.push(`${String(response.status)} -> ${nextUrl}`);
      currentUrl = nextUrl;
      continue;
    }

    return {
      ok: response.status === 200,
      status: response.status,
      hops: redirectChain.length,
      redirectChain,
      detail: `HTTP ${String(response.status)}`,
    };
  }

  return {
    ok: false,
    status: null,
    hops: redirectChain.length,
    redirectChain,
    detail: `Exceeded maximum redirects (${String(MAX_REDIRECTS)})`,
  };
}

/** Simple HEAD -> GET check expecting HTTP 200 (follows standard redirects). */
export async function checkResourceOk(
  url: string,
  fetchImpl: typeof fetch,
): Promise<{ ok: boolean; detail: string }> {
  try {
    const response = await headOrGet(url, fetchImpl, "follow");
    return response.status === 200
      ? { ok: true, detail: "HTTP 200" }
      : { ok: false, detail: `HTTP ${String(response.status)}` };
  } catch (error) {
    return {
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}
