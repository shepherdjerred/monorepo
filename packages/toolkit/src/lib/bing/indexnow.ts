export const INDEXNOW_ENDPOINT = "https://api.indexnow.org/indexnow";
export const INDEXNOW_MAX_URLS = 10_000;
export const DEFAULT_SITEMAP_MAX_DEPTH = 3;

const INDEXNOW_KEY_PATTERN = /^[a-zA-Z0-9-]{8,128}$/u;
const HOSTNAME_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/u;

export type IndexNowSubmitOptions = {
  readonly host: string;
  readonly key: string;
  readonly keyLocation?: string | undefined;
  readonly urlList: readonly string[];
  readonly verifyKeyFile?: boolean | undefined;
  readonly dryRun?: boolean | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
};

export type IndexNowSubmitResult = {
  readonly status: "ok" | "accepted" | "dry_run";
  readonly httpStatus: number | null;
  readonly message: string;
  readonly host: string;
  readonly keyLocation: string;
  readonly keyVerified: boolean;
  readonly submittedCount: number;
  readonly urlList: readonly string[];
};

export type ExtractSitemapOptions = {
  readonly maxUrls?: number | undefined;
  readonly maxDepth?: number | undefined;
};

function normalizeHost(rawHost: string): string {
  const host = rawHost.trim().toLowerCase();
  if (!HOSTNAME_PATTERN.test(host)) {
    throw new Error(
      `Invalid IndexNow host "${rawHost}". Expected a bare hostname such as sjer.red (without protocol or path).`,
    );
  }
  return host;
}

function validateUrlOnHost(
  rawUrl: string,
  expectedHost: string,
  label: string,
): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid ${label}: "${rawUrl}".`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Invalid ${label}: "${rawUrl}". Only http:// and https:// URLs are allowed.`,
    );
  }
  if (parsed.hostname.toLowerCase() !== expectedHost) {
    throw new Error(
      `Invalid ${label}: "${rawUrl}" does not match host "${expectedHost}".`,
    );
  }
  return parsed.toString();
}

function validateAndDeduplicateUrls(
  urlList: readonly string[],
  host: string,
): string[] {
  if (urlList.length === 0) {
    throw new Error("IndexNow requires at least one URL to submit.");
  }
  if (urlList.length > INDEXNOW_MAX_URLS) {
    throw new Error(
      `IndexNow allows at most ${String(INDEXNOW_MAX_URLS)} URLs per request (received ${String(urlList.length)}).`,
    );
  }
  const seen = new Set<string>();
  const validated: string[] = [];
  for (const rawUrl of urlList) {
    const normalized = validateUrlOnHost(rawUrl.trim(), host, "URL");
    if (!seen.has(normalized)) {
      seen.add(normalized);
      validated.push(normalized);
    }
  }
  return validated;
}

async function verifyIndexNowKeyFile(
  keyLocation: string,
  key: string,
  fetchImpl: typeof fetch,
): Promise<void> {
  let response: Response;
  try {
    response = await fetchImpl(keyLocation, { method: "GET" });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Failed to fetch IndexNow key file at ${keyLocation}: ${detail}`,
      { cause: error },
    );
  }
  if (response.status !== 200) {
    throw new Error(
      `IndexNow key file verification failed at ${keyLocation}: expected HTTP 200, received HTTP ${String(response.status)}.`,
    );
  }
  const rawBody = await response.text();
  if (rawBody.trim() !== key) {
    throw new Error(
      `IndexNow key file verification failed at ${keyLocation}: file contents do not match the configured IndexNow key.`,
    );
  }
}

function interpretIndexNowError(status: number, bodyText: string): Error {
  const detail = bodyText.trim().slice(0, 300);
  const suffix = detail.length > 0 ? ` (${detail})` : "";
  switch (status) {
    case 400:
      return new Error(
        `IndexNow rejected request (HTTP 400 Bad Request): invalid payload format${suffix}.`,
      );
    case 403:
      return new Error(
        `IndexNow rejected key (HTTP 403 Forbidden): key file not valid or does not match host${suffix}.`,
      );
    case 422:
      return new Error(
        `IndexNow rejected URLs (HTTP 422 Unprocessable Entity): URLs do not belong to host or key does not match schema${suffix}.`,
      );
    case 429:
      return new Error(
        `IndexNow rate limited request (HTTP 429 Too Many Requests): retry later${suffix}.`,
      );
    default:
      return new Error(
        `IndexNow submission failed (HTTP ${String(status)})${suffix}.`,
      );
  }
}

export async function submitIndexNow(
  options: IndexNowSubmitOptions,
): Promise<IndexNowSubmitResult> {
  const host = normalizeHost(options.host);
  const key = options.key.trim();
  if (!INDEXNOW_KEY_PATTERN.test(key)) {
    throw new Error(
      "Invalid IndexNow key format. Expected 8-128 characters using letters, digits, or dashes.",
    );
  }

  const urls = validateAndDeduplicateUrls(options.urlList, host);
  const keyLocation = validateUrlOnHost(
    options.keyLocation ?? `https://${host}/${key}.txt`,
    host,
    "keyLocation",
  );
  const verifyKeyFile = options.verifyKeyFile ?? true;
  const dryRun = options.dryRun ?? false;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  if (verifyKeyFile) {
    await verifyIndexNowKeyFile(keyLocation, key, fetchImpl);
  }

  if (dryRun) {
    return {
      status: "dry_run",
      httpStatus: null,
      message: `Dry run: would submit ${String(urls.length)} URL(s) for ${host}.`,
      host,
      keyLocation,
      keyVerified: verifyKeyFile,
      submittedCount: urls.length,
      urlList: urls,
    };
  }

  let response: Response;
  try {
    response = await fetchImpl(INDEXNOW_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify({
        host,
        key,
        keyLocation,
        urlList: urls,
      }),
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`IndexNow submission network error: ${detail}`, {
      cause: error,
    });
  }

  if (response.status === 200) {
    return {
      status: "ok",
      httpStatus: 200,
      message: `Submitted ${String(urls.length)} URL(s) to IndexNow (HTTP 200 OK).`,
      host,
      keyLocation,
      keyVerified: verifyKeyFile,
      submittedCount: urls.length,
      urlList: urls,
    };
  }

  if (response.status === 202) {
    return {
      status: "accepted",
      httpStatus: 202,
      message: `IndexNow accepted ${String(urls.length)} URL(s) (HTTP 202 Accepted; key validation pending).`,
      host,
      keyLocation,
      keyVerified: verifyKeyFile,
      submittedCount: urls.length,
      urlList: urls,
    };
  }

  const bodyText = await response.text().catch(() => "");
  throw interpretIndexNowError(response.status, bodyText);
}

function decodeXmlEntities(raw: string): string {
  const withoutCdata = raw.replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/u, "$1");
  return withoutCdata
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .trim();
}

function extractLocValues(xml: string, blockTag: "sitemap" | "url"): string[] {
  const blockPattern = new RegExp(
    String.raw`<${blockTag}(?:\s[^>]*)?>([\s\S]*?)</${blockTag}>`,
    "gi",
  );
  const locPattern = /<loc(?:\s[^>]*)?>([\s\S]*?)<\/loc>/i;
  const results: string[] = [];

  for (const match of xml.matchAll(blockPattern)) {
    const inner = match[1];
    if (inner === undefined) {
      continue;
    }
    const locMatch = locPattern.exec(inner);
    if (locMatch?.[1] !== undefined) {
      const value = decodeXmlEntities(locMatch[1]);
      if (value.length > 0) {
        results.push(value);
      }
    }
  }
  return results;
}

type SitemapCrawlState = {
  readonly fetchImpl: typeof fetch;
  readonly maxUrls: number;
  readonly maxDepth: number;
  readonly visited: Set<string>;
  readonly urls: string[];
  readonly seenUrls: Set<string>;
};

function appendUrlEntries(xml: string, state: SitemapCrawlState): void {
  const entries = extractLocValues(xml, "url");
  for (const entry of entries) {
    if (state.urls.length >= state.maxUrls) {
      break;
    }
    if (!state.seenUrls.has(entry)) {
      state.seenUrls.add(entry);
      state.urls.push(entry);
    }
  }
}

async function collectSitemapUrls(
  sitemapUrl: string,
  depth: number,
  state: SitemapCrawlState,
): Promise<void> {
  if (depth > state.maxDepth || state.urls.length >= state.maxUrls) {
    return;
  }
  const normalizedUrl = new URL(sitemapUrl).toString();
  if (state.visited.has(normalizedUrl)) {
    return;
  }
  state.visited.add(normalizedUrl);

  const response = await state.fetchImpl(normalizedUrl, { method: "GET" });
  if (!response.ok) {
    throw new Error(
      `Failed to fetch sitemap ${normalizedUrl}: HTTP ${String(response.status)}.`,
    );
  }
  const xml = await response.text();

  if (/<sitemapindex(?:\s|>)/iu.test(xml)) {
    for (const child of extractLocValues(xml, "sitemap")) {
      if (state.urls.length >= state.maxUrls) {
        break;
      }
      await collectSitemapUrls(child, depth + 1, state);
    }
    return;
  }

  if (/<urlset(?:\s|>)/iu.test(xml)) {
    appendUrlEntries(xml, state);
    return;
  }

  throw new Error(
    `Unrecognized sitemap XML at ${normalizedUrl}: expected <urlset> or <sitemapindex>.`,
  );
}

export async function extractSitemapUrls(
  sitemapUrl: string,
  fetchImpl: typeof fetch = globalThis.fetch,
  options: ExtractSitemapOptions = {},
): Promise<string[]> {
  const parsed = new URL(sitemapUrl);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Sitemap URL must use http:// or https://: "${sitemapUrl}".`,
    );
  }
  const maxUrls = options.maxUrls ?? INDEXNOW_MAX_URLS;
  const maxDepth = options.maxDepth ?? DEFAULT_SITEMAP_MAX_DEPTH;
  const state: SitemapCrawlState = {
    fetchImpl,
    maxUrls,
    maxDepth,
    visited: new Set<string>(),
    urls: [],
    seenUrls: new Set<string>(),
  };
  await collectSitemapUrls(parsed.toString(), 0, state);
  return state.urls;
}
