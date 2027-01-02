import { randomUUID } from "node:crypto";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { publicUrls } from "./static-site-public.ts";
import type { StaticSiteSelection } from "./static-site-selection.ts";

export type PageFile = {
  url: string;
  page: string;
  kind: "script" | "stylesheet";
};
type Answer = { status: number; type: string } | { error: string };

/** Live sites name at most a few dozen; far more means a broken page. */
const MAX_PAGE_FILES = 200;
const CONCURRENT_FILES = 8;
const REQUEST_TIMEOUT_MS = 10_000;
/** The waits before the second and later tries of one file. */
const RETRY_WAITS_MS = [2000, 5000, 10_000] as const;
const CONTENT_TYPES = {
  script: /^(?:text|application)\/(?:x-)?javascript\b/i,
  stylesheet: /^text\/css\b/i,
};

/** The full address, or null when there is none for a browser to load. */
function resolve(
  reference: string | null,
  base: string,
  page: string,
): URL | null {
  if (reference === null || reference.trim() === "") return null;
  const url = URL.parse(reference, base);
  if (url === null)
    throw new Error(
      `Page ${page} has an address that no browser can load: ${reference}`,
    );
  return url;
}

/** A `type` that makes a browser load `src`: none, a module or JavaScript. */
function runs(type: string | null): boolean {
  const named = type?.trim().toLowerCase() ?? "";
  return named === "" || named === "module" || CONTENT_TYPES.script.test(named);
}

/**
 * The files a browser loads from the page's own site. Anything it would not
 * request is left out, so valid but unusual HTML cannot fail a release.
 */
async function namedFiles(html: string, page: string): Promise<PageFile[]> {
  const files: PageFile[] = [];
  let base: string | null = null;
  let templates = 0;
  const add = (reference: string | null, kind: PageFile["kind"]) => {
    const url = templates > 0 ? null : resolve(reference, base ?? page, page);
    // Another site's file says nothing about this release.
    if (url?.origin !== new URL(page).origin) return;
    url.hash = "";
    files.push({ url: url.href, page, kind });
  };
  await new HTMLRewriter()
    .on("template", {
      element: (element) => {
        // A self-closed one, as in an SVG, holds nothing and has no end tag.
        if (!element.canHaveContent) return;
        templates += 1;
        element.onEndTag(() => {
          templates -= 1;
        });
      },
    })
    .on("base[href]", {
      element: (element) => {
        // Browsers use the first base, and ignore one they cannot parse.
        if (templates > 0) return;
        base ??=
          URL.parse(element.getAttribute("href") ?? "", page)?.href ?? page;
      },
    })
    .on("script[src]", {
      element: (element) => {
        if (runs(element.getAttribute("type")))
          add(element.getAttribute("src"), "script");
      },
    })
    .on("link[rel][href]", {
      element: (element) => {
        const rel = element.getAttribute("rel")?.toLowerCase().split(/\s+/u);
        const as = element.getAttribute("as")?.toLowerCase() ?? "";
        const href = element.getAttribute("href");
        if (
          ["", "script"].includes(as) &&
          rel?.includes("modulepreload") === true
        )
          add(href, "script");
        if (rel?.includes("stylesheet") === true && !rel.includes("alternate"))
          add(href, "stylesheet");
      },
    })
    .transform(new Response(html))
    .text();
  return files;
}

/** The site's own scripts and stylesheets that its entrypoint pages load. */
export async function entrypointPageFiles(
  pipeline: StaticSiteSelection["pipeline"],
  source: string,
): Promise<PageFile[]> {
  const urls = publicUrls(pipeline);
  const named = await Promise.all(
    pipeline.entrypoints.map(async (entrypoint, index) => {
      const url = urls[index];
      if (url === undefined || !entrypoint.endsWith(".html")) return [];
      const html = await Bun.file(path.join(source, entrypoint)).text();
      return await namedFiles(html, url);
    }),
  );
  const files = [
    ...new Map(named.flat().map((file) => [file.url, file])).values(),
  ];
  if (files.length > MAX_PAGE_FILES)
    throw new Error(
      `Static site ${pipeline.bucket} names ${String(files.length)} scripts and stylesheets on its entrypoint pages; at most ${String(MAX_PAGE_FILES)} are checked`,
    );
  return files;
}

type Check = {
  bucket: string;
  files: readonly PageFile[];
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  signal: AbortSignal;
};

async function request(check: Check, url: string): Promise<Answer> {
  try {
    const response = await check.fetch(url, {
      signal: AbortSignal.any([
        check.signal,
        AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      ]),
      redirect: "manual",
    });
    await response.body?.cancel();
    return {
      status: response.status,
      type: response.headers.get("content-type") ?? "no content type",
    };
  } catch (error) {
    check.signal.throwIfAborted();
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

function loads(answer: Answer, kind: PageFile["kind"]): boolean {
  return (
    "status" in answer &&
    answer.status === 200 &&
    CONTENT_TYPES[kind].test(answer.type)
  );
}

/** A CDN caches by full URL, so a query it has never seen reaches the site. */
function pastCache(url: string): string {
  const fresh = new URL(url);
  fresh.searchParams.set("delivery-check", randomUUID());
  return fresh.href;
}

function describe(answer: Answer): string {
  return "error" in answer
    ? `no answer: ${answer.error}`
    : `HTTP ${String(answer.status)}, ${answer.type}`;
}

/** Why one try found the file unusable, or null when it loads. */
async function problem(check: Check, file: PageFile): Promise<string | null> {
  const fromSite = await request(check, pastCache(file.url));
  if (!loads(fromSite, file.kind)) {
    const unavailable =
      "error" in fromSite || fromSite.status === 429 || fromSite.status >= 500;
    return `${unavailable ? "the site could not serve it" : "the site does not have it"} (${describe(fromSite)})`;
  }
  const served = await request(check, file.url);
  return loads(served, file.kind)
    ? null
    : `the site has it, but the CDN still gives visitors a stale or failed answer (${describe(served)})`;
}

async function lastingProblem(
  check: Check,
  file: PageFile,
): Promise<string | null> {
  for (let retry = 0; ; retry++) {
    const found = await problem(check, file);
    if (found === null) return null;
    const wait = RETRY_WAITS_MS[retry];
    if (wait === undefined)
      return `Static site ${check.bucket}: page ${file.page} needs the ${file.kind} ${file.url}, but ${found}`;
    await delay(wait, undefined, { signal: check.signal });
  }
}

/**
 * Check that the files the entrypoint pages need load, since a page without its
 * scripts is blank. Each is requested past the CDN's cache first, so a missing
 * file is never requested at its public URL: the CDN would keep that 404.
 */
export async function verifyPublicPageFiles(check: Check): Promise<void> {
  for (let start = 0; start < check.files.length; start += CONCURRENT_FILES) {
    const problems = await Promise.all(
      check.files
        .slice(start, start + CONCURRENT_FILES)
        .map((file) => lastingProblem(check, file)),
    );
    const lasting = problems.filter((found) => found !== null);
    if (lasting.length > 0) throw new Error(lasting.join("\n"));
  }
}
