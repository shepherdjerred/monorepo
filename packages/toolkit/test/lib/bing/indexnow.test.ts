import { describe, expect, test } from "vitest";
import {
  INDEXNOW_ENDPOINT,
  INDEXNOW_MAX_URLS,
  extractSitemapUrls,
  submitIndexNow,
} from "#lib/bing/indexnow.ts";
import {
  getRequestUrl,
  makeRawMockFetch as makeMockFetch,
} from "@shepherdjerred/ops-clients/test-support/web-insights.ts";

const VALID_KEY = "abcd".repeat(8);

describe("submitIndexNow", () => {
  test("verifies key file and submits URLs (HTTP 200 and 202)", async () => {
    const calls: {
      readonly method: string;
      readonly url: string;
      readonly body: unknown;
    }[] = [];
    let submitStatus = 200;

    const mockFetch = makeMockFetch(async (input, init) => {
      const url = getRequestUrl(input);
      const method = init?.method ?? "GET";
      const body: unknown =
        typeof init?.body === "string" ? JSON.parse(init.body) : null;
      calls.push({ method, url, body });

      if (url === `https://sjer.red/${VALID_KEY}.txt`) {
        return new Response(`${VALID_KEY}\n`, { status: 200 });
      }
      if (url === INDEXNOW_ENDPOINT) {
        return new Response("", { status: submitStatus });
      }
      return new Response("not found", { status: 404 });
    });

    const okResult = await submitIndexNow({
      host: "sjer.red",
      key: VALID_KEY,
      urlList: [
        "https://sjer.red/blog/a",
        "https://sjer.red/blog/b",
        "https://sjer.red/blog/a",
      ],
      fetchImpl: mockFetch,
    });

    expect(okResult).toMatchObject({
      status: "ok",
      httpStatus: 200,
      host: "sjer.red",
      keyLocation: `https://sjer.red/${VALID_KEY}.txt`,
      keyVerified: true,
      submittedCount: 2,
    });
    expect(calls[1]?.body).toEqual({
      host: "sjer.red",
      key: VALID_KEY,
      keyLocation: `https://sjer.red/${VALID_KEY}.txt`,
      urlList: ["https://sjer.red/blog/a", "https://sjer.red/blog/b"],
    });

    submitStatus = 202;
    const acceptedResult = await submitIndexNow({
      host: "sjer.red",
      key: VALID_KEY,
      urlList: ["https://sjer.red/blog/c"],
      verifyKeyFile: false,
      fetchImpl: mockFetch,
    });
    expect(acceptedResult.status).toBe("accepted");
    expect(acceptedResult.httpStatus).toBe(202);
    expect(acceptedResult.keyVerified).toBe(false);
  });

  test("dryRun validates and checks key file without POSTing to IndexNow", async () => {
    const urlsCalled: string[] = [];
    const mockFetch = makeMockFetch(async (input) => {
      const url = getRequestUrl(input);
      urlsCalled.push(url);
      return url === `https://sjer.red/${VALID_KEY}.txt`
        ? new Response(VALID_KEY, { status: 200 })
        : new Response("should not POST", { status: 500 });
    });

    const result = await submitIndexNow({
      host: "sjer.red",
      key: VALID_KEY,
      urlList: ["https://sjer.red/"],
      dryRun: true,
      fetchImpl: mockFetch,
    });

    expect(result.status).toBe("dry_run");
    expect(result.httpStatus).toBeNull();
    expect(urlsCalled).toEqual([`https://sjer.red/${VALID_KEY}.txt`]);
  });

  test("fails when key file verification returns non-200 or mismatched content", async () => {
    const notFoundFetch = makeMockFetch(
      async () => new Response("missing", { status: 404 }),
    );
    await expect(
      submitIndexNow({
        host: "sjer.red",
        key: VALID_KEY,
        urlList: ["https://sjer.red/"],
        fetchImpl: notFoundFetch,
      }),
    ).rejects.toThrow("expected HTTP 200, received HTTP 404");

    const mismatchFetch = makeMockFetch(
      async () => new Response("different-key-contents", { status: 200 }),
    );
    await expect(
      submitIndexNow({
        host: "sjer.red",
        key: VALID_KEY,
        urlList: ["https://sjer.red/"],
        fetchImpl: mismatchFetch,
      }),
    ).rejects.toThrow("file contents do not match");
  });

  test("interprets 403, 422, and 429 error responses cleanly", async () => {
    for (const [status, expectedText] of [
      [403, "HTTP 403 Forbidden"],
      [422, "HTTP 422 Unprocessable Entity"],
      [429, "HTTP 429 Too Many Requests"],
    ] as const) {
      const mockFetch = makeMockFetch(
        async () => new Response("error detail", { status }),
      );
      await expect(
        submitIndexNow({
          host: "sjer.red",
          key: VALID_KEY,
          urlList: ["https://sjer.red/"],
          verifyKeyFile: false,
          fetchImpl: mockFetch,
        }),
      ).rejects.toThrow(expectedText);
    }
  });

  test("rejects mismatched host URLs, non-http protocols, empty list, and >10,000 URLs", async () => {
    await expect(
      submitIndexNow({
        host: "sjer.red",
        key: VALID_KEY,
        urlList: ["https://other.example/page"],
        verifyKeyFile: false,
      }),
    ).rejects.toThrow('does not match host "sjer.red"');

    await expect(
      submitIndexNow({
        host: "sjer.red",
        key: VALID_KEY,
        urlList: ["ftp://sjer.red/file"],
        verifyKeyFile: false,
      }),
    ).rejects.toThrow("Only http:// and https:// URLs are allowed");

    await expect(
      submitIndexNow({
        host: "sjer.red",
        key: VALID_KEY,
        urlList: [],
        verifyKeyFile: false,
      }),
    ).rejects.toThrow("at least one URL");

    const tooMany = Array.from(
      { length: INDEXNOW_MAX_URLS + 1 },
      (_, idx) => `https://sjer.red/p/${String(idx)}`,
    );
    await expect(
      submitIndexNow({
        host: "sjer.red",
        key: VALID_KEY,
        urlList: tooMany,
        verifyKeyFile: false,
      }),
    ).rejects.toThrow("at most 10000 URLs");
  });
});

describe("extractSitemapUrls", () => {
  test("extracts URLs recursively from sitemapindex and urlset with entity decoding and cycle protection", async () => {
    const pages: Record<string, string> = {
      "https://sjer.red/sitemap-index.xml": `<?xml version="1.0" encoding="UTF-8"?>
        <sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
          <sitemap><loc>https://sjer.red/sitemap-0.xml</loc></sitemap>
          <sitemap><loc>https://sjer.red/sitemap-index.xml</loc></sitemap>
        </sitemapindex>`,
      "https://sjer.red/sitemap-0.xml": `<?xml version="1.0" encoding="UTF-8"?>
        <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
          <url><loc>https://sjer.red/</loc></url>
          <url><loc>https://sjer.red/blog?a=1&amp;b=2</loc></url>
          <url><loc><![CDATA[https://sjer.red/notes/]]></loc></url>
        </urlset>`,
    };

    const mockFetch = makeMockFetch(async (input) => {
      const url = getRequestUrl(input);
      const body = pages[url];
      return body === undefined
        ? new Response("missing", { status: 404 })
        : new Response(body, { status: 200 });
    });

    const urls = await extractSitemapUrls(
      "https://sjer.red/sitemap-index.xml",
      mockFetch,
    );
    expect(urls).toEqual([
      "https://sjer.red/",
      "https://sjer.red/blog?a=1&b=2",
      "https://sjer.red/notes/",
    ]);

    const limited = await extractSitemapUrls(
      "https://sjer.red/sitemap-index.xml",
      mockFetch,
      { maxUrls: 2 },
    );
    expect(limited).toHaveLength(2);
  });
});
