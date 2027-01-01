import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type * as Timers from "node:timers/promises";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  entrypointPageFiles,
  verifyPublicPageFiles,
} from "./static-site-page-files.ts";

vi.mock("node:timers/promises", async (original) => ({
  ...(await original<typeof Timers>()),
  setTimeout: vi.fn(() => Promise.resolve()),
}));
const waits = vi.mocked(delay);

const PAGE = "https://site.example.com/app/";
const SCRIPT = "https://site.example.com/main.js";
const JS = "text/javascript";

let source: string;
beforeEach(async () => {
  waits.mockClear();
  source = await mkdtemp(path.join(tmpdir(), "static-page-files-"));
});
afterEach(async () => {
  await rm(source, { recursive: true });
});

async function named(pages: Record<string, string>) {
  for (const [name, html] of Object.entries(pages))
    await Bun.write(path.join(source, name), html);
  return await entrypointPageFiles(
    {
      kind: "static-site",
      archiveComponent: "site:example",
      bucket: "example",
      immutablePrefixes: [],
      extraExcludes: [],
      entrypoints: Object.keys(pages),
      verification: { url: "https://site.example.com/", expectedStatus: 200 },
    },
    source,
  );
}

/** Serve `main.js`; `past` tells a request that skips the CDN's cache. */
function verify(
  answer: (past: boolean, url: string) => Response | Error,
  signal = new AbortController().signal,
) {
  const fetch = vi.fn((url: string) => {
    const given = answer(url.includes("delivery-check="), url);
    return given instanceof Error
      ? Promise.reject(given)
      : Promise.resolve(given);
  });
  const files = [{ url: SCRIPT, page: PAGE, kind: "script" as const }];
  const checked = verifyPublicPageFiles({
    bucket: "example",
    files,
    fetch,
    signal,
  });
  return { checked, fetch };
}

function file(type = JS, status = 200): Response {
  return new Response("body", { status, headers: { "content-type": type } });
}

test("finds the site's own scripts and stylesheets, each once", async () => {
  const html = `
    <script type="module" src="/app/assets/main-abc.js"></script>
    <script src="theme.js#x"></script>
    <script>inline()</script>
    <link rel="modulepreload" href="/app/assets/chunk-def.js">
    <link href="/app/assets/main-abc.css" rel="StyleSheet">
    <link rel="icon" href="/favicon.svg">
    <!-- <script src="/commented-out.js"></script> -->
    <script src="https://analytics.example.net/tag.js"></script>`;
  const files = await named({
    "app/index.html": html,
    "index.html": '<script src="/app/assets/main-abc.js"></script>',
    "robots.txt": '<script src="/not-a-page.js"></script>',
  });
  expect(files.map(({ url, kind }) => `${kind} ${url}`).toSorted()).toEqual([
    "script https://site.example.com/app/assets/chunk-def.js",
    "script https://site.example.com/app/assets/main-abc.js",
    "script https://site.example.com/app/theme.js",
    "stylesheet https://site.example.com/app/assets/main-abc.css",
  ]);
});

test.each([
  ["an empty address", '<script src=""></script>'],
  ["a data block", '<script type="application/json" src="/d.json"></script>'],
  ["an import map", '<script type="importmap" src="/i.json"></script>'],
  ["rules", '<script type="speculationrules" src="/r.json"></script>'],
  ["a template", '<template><script src="/t.js"></script></template>'],
  ["an alternate style", '<link rel="alternate stylesheet" href="/a.css">'],
  ["a style preload", '<link rel="modulepreload" as="style" href="/a.css">'],
  ["a base on another site", '<base href="https://cdn.example.net/">'],
])("leaves out %s", async (name, html) => {
  const after = '<script type="text/javascript" src="main.js"></script>';
  const files = await named({ "index.html": html + after });
  expect(files.map(({ url }) => url)).toEqual(
    name === "a base on another site" ? [] : [SCRIPT],
  );
});

test("refuses an address no browser can load", async () => {
  await expect(
    named({ "app/index.html": '<script src="http://"></script>' }),
  ).rejects.toThrow(
    `Page ${PAGE} has an address that no browser can load: http://`,
  );
});

test.each([
  '<base href="http://">',
  '<template><base href="/other/"></template>',
  "<svg><template/></svg>",
])("ignores %s, as browsers do", async (html) => {
  const preload = '<link rel="modulepreload" as="" href="main.js">';
  const files = await named({ "index.html": html + preload });
  expect(files.map(({ url }) => url)).toEqual([SCRIPT]);
});

test("the first base address applies to the files after it", async () => {
  const files = await named({
    "app/index.html":
      '<base href="/"><base href="/other/"><script src="main.js"></script>',
  });
  expect(files.map(({ url }) => url)).toEqual([SCRIPT]);
});

test("refuses a site naming more files than it will check", async () => {
  const scripts = Array.from(
    { length: 201 },
    (_, index) => `<script src="/${String(index)}.js"></script>`,
  );
  await expect(named({ "index.html": scripts.join("") })).rejects.toThrow(
    "Static site example names 201",
  );
});

test("a file that loads is asked for past the cache, then as a visitor would", async () => {
  const { checked, fetch } = verify(() => file());
  await checked;
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    expect.stringContaining(`${SCRIPT}?delivery-check=`),
    SCRIPT,
  ]);
  expect(waits).not.toHaveBeenCalled();
});

test.each([
  ["a network error", () => new Error("connection reset")],
  ["a server error", () => file("text/html", 503)],
  ["a rate limit", () => file("text/plain", 429)],
])("%s that passes does not fail the release", async (_, fault) => {
  let requests = 0;
  const { checked } = verify(() => (requests++ < 2 ? fault() : file()));
  await checked;
  expect(waits.mock.calls.map(([milliseconds]) => milliseconds)).toEqual([
    2000, 5000,
  ]);
});

test.each([
  ["missing", file("text/html", 404), "the site does not have it (HTTP 404"],
  ["a page", file("text/html"), "does not have it (HTTP 200, text/html)"],
  ["redirected", file(JS, 302), "the site does not have it (HTTP 302"],
  ["failing", file("text/html", 503), "could not serve it (HTTP 503"],
])(
  "a file that stays %s fails, naming site, page and file",
  async (_, answer, reason) => {
    const { checked, fetch } = verify(() => answer.clone());
    await expect(checked).rejects.toThrow(reason);
    await expect(checked).rejects.toThrow(
      `Static site example: page ${PAGE} needs the script ${SCRIPT}, but`,
    );
    expect(fetch).toHaveBeenCalledTimes(4);
    // The CDN would keep a 404 for the public URL, so it is never asked.
    expect(fetch).not.toHaveBeenCalledWith(SCRIPT, expect.anything());
  },
);

test("a saved 404 is waited out when the site has the file", async () => {
  let saved = 2;
  const { checked } = verify((past) =>
    past || saved-- <= 0 ? file() : file("text/html", 404),
  );
  await checked;
  expect(waits).toHaveBeenCalledTimes(2);
});

test("a saved 404 that stays is reported as the CDN's, not the release's", async () => {
  const { checked } = verify((past) =>
    past ? file() : file("text/html", 404),
  );
  await expect(checked).rejects.toThrow(
    "the site has it, but the CDN still gives visitors a stale or failed answer (HTTP 404",
  );
});

test("cancellation stops the check without a retry", async () => {
  const canceled = new AbortController();
  const { checked, fetch } = verify(() => {
    canceled.abort(new Error("canceled"));
    return new Error("request aborted");
  }, canceled.signal);
  await expect(checked).rejects.toThrow("canceled");
  expect(fetch).toHaveBeenCalledTimes(1);
});
