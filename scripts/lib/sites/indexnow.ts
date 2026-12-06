import path from "node:path";

export const INDEXNOW_KEY = "4f8a2e9c7b1d4a6e8c3f5b2d9a1e7c4f"; // gitleaks:allow — public IndexNow verification key served at /<key>.txt
const INDEXNOW_ENDPOINT = "https://api.indexnow.org/indexnow";
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_URLS_PER_SUBMISSION = 10_000;

const NON_INDEXED_HOSTS = new Set([
  "beta.scout-for-lol.com",
  "stocks.sjer.red",
  "ppl.glitter-boys.com",
  "public.sjer.red",
]);

export type IndexNowFetcher = (
  url: string,
  init: RequestInit,
) => Promise<Response>;

export type IndexNowResult =
  | { status: "skipped"; reason: string; host: string; urls: string[] }
  | { status: "submitted"; host: string; httpStatus: number; urls: string[] }
  | { status: "failed"; host: string; reason: string; urls: string[] };

export type SubmitIndexNowOptions = {
  siteUrl: string;
  distDir: string;
  dryRun?: boolean;
  fetchImpl?: IndexNowFetcher;
  timeoutMs?: number;
};

function decodeXmlEntities(value: string): string {
  return value
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'");
}

function extractLocUrls(xml: string): string[] {
  const urls: string[] = [];
  for (const match of xml.matchAll(/<loc>([^<]+)<\/loc>/gu)) {
    const trimmed = match[1]?.trim();
    if (trimmed !== undefined && trimmed.length > 0) {
      urls.push(decodeXmlEntities(trimmed));
    }
  }
  return urls;
}

async function readIfExists(filePath: string): Promise<string | null> {
  const file = Bun.file(filePath);
  return (await file.exists()) ? file.text() : null;
}

function isUrlOnHost(candidate: string, host: string): boolean {
  try {
    return new URL(candidate).hostname === host;
  } catch {
    return false;
  }
}

function addHostUrls(xml: string, host: string, target: Set<string>): void {
  for (const pageUrl of extractLocUrls(xml)) {
    if (isUrlOnHost(pageUrl, host)) {
      target.add(pageUrl);
    }
  }
}

async function collectFromSitemapIndex(
  distDir: string,
  host: string,
  target: Set<string>,
): Promise<void> {
  const indexXml = await readIfExists(path.join(distDir, "sitemap-index.xml"));
  if (indexXml === null) {
    return;
  }
  for (const loc of extractLocUrls(indexXml)) {
    if (!isUrlOnHost(loc, host)) {
      continue;
    }
    const pathname = new URL(loc).pathname.replace(/^\/+/u, "");
    if (!pathname.endsWith(".xml") || pathname.includes("..")) {
      target.add(loc);
      continue;
    }
    const childXml = await readIfExists(path.join(distDir, pathname));
    if (childXml !== null) {
      addHostUrls(childXml, host, target);
    }
  }
}

async function collectFromFlatSitemap(
  distDir: string,
  host: string,
  target: Set<string>,
): Promise<void> {
  for (const candidate of ["sitemap-0.xml", "sitemap.xml"]) {
    const xml = await readIfExists(path.join(distDir, candidate));
    if (xml === null) {
      continue;
    }
    addHostUrls(xml, host, target);
    if (target.size > 0) {
      return;
    }
  }
}

export async function collectIndexNowUrls(
  distDir: string,
  siteUrl: string,
): Promise<string[]> {
  const host = new URL(siteUrl).hostname;
  const collected = new Set<string>();

  await collectFromSitemapIndex(distDir, host, collected);
  if (collected.size === 0) {
    await collectFromFlatSitemap(distDir, host, collected);
  }

  return collected.size === 0
    ? [siteUrl]
    : [...collected].slice(0, MAX_URLS_PER_SUBMISSION);
}

export async function submitIndexNowUrls(
  options: SubmitIndexNowOptions,
): Promise<IndexNowResult> {
  const host = new URL(options.siteUrl).hostname;
  if (options.dryRun === true) {
    return { status: "skipped", reason: "dry-run", host, urls: [] };
  }
  if (NON_INDEXED_HOSTS.has(host)) {
    return { status: "skipped", reason: "non-indexed host", host, urls: [] };
  }

  const urls = await collectIndexNowUrls(options.distDir, options.siteUrl);
  const fetchImpl: IndexNowFetcher = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const payload = {
    host,
    key: INDEXNOW_KEY,
    keyLocation: `https://${host}/${INDEXNOW_KEY}.txt`,
    urlList: urls,
  };

  try {
    const response = await fetchImpl(INDEXNOW_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.ok) {
      return {
        status: "submitted",
        host,
        httpStatus: response.status,
        urls,
      };
    }
    return {
      status: "failed",
      host,
      reason: `HTTP ${String(response.status)}`,
      urls,
    };
  } catch (error) {
    return {
      status: "failed",
      host,
      reason: error instanceof Error ? error.message : String(error),
      urls,
    };
  }
}
