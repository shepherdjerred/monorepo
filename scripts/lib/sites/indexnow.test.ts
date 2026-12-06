import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  INDEXNOW_KEY,
  collectIndexNowUrls,
  submitIndexNowUrls,
  type IndexNowFetcher,
} from "./indexnow.ts";

async function withTempDist(
  fn: (distDir: string) => Promise<void>,
): Promise<void> {
  const distDir = await mkdtemp(path.join(tmpdir(), "indexnow-test-"));
  try {
    await fn(distDir);
  } finally {
    await rm(distDir, { recursive: true, force: true });
  }
}

const http429Fetch: IndexNowFetcher = async () =>
  new Response("rate limited", { status: 429 });

const networkErrorFetch: IndexNowFetcher = async () => {
  throw new Error("network unreachable");
};

describe("IndexNow submission", () => {
  test("uses the unified public IndexNow verification key", () => {
    expect(INDEXNOW_KEY).toBe("cf4850de621ae187da7b7a92a827afd1");
  });

  test("reads URLs from sitemap-0.xml and posts the expected payload", async () => {
    await withTempDist(async (distDir) => {
      await Bun.write(
        path.join(distDir, "sitemap-0.xml"),
        [
          '<?xml version="1.0" encoding="UTF-8"?>',
          '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
          "  <url><loc>https://cook.sjer.red/</loc></url>",
          "  <url><loc>https://cook.sjer.red/guide/?a=1&amp;b=2</loc></url>",
          "  <url><loc>https://other.example.com/ignored</loc></url>",
          "</urlset>",
        ].join("\n"),
      );

      let capturedUrl = "";
      let capturedMethod = "";
      let capturedBody: unknown = null;
      const mockFetch: IndexNowFetcher = async (url, init) => {
        capturedUrl = url;
        capturedMethod = init.method ?? "";
        capturedBody =
          typeof init.body === "string" ? JSON.parse(init.body) : null;
        return new Response(null, { status: 200 });
      };

      const result = await submitIndexNowUrls({
        siteUrl: "https://cook.sjer.red",
        distDir,
        fetchImpl: mockFetch,
      });

      expect(result).toEqual({
        status: "submitted",
        host: "cook.sjer.red",
        httpStatus: 200,
        urls: [
          "https://cook.sjer.red/",
          "https://cook.sjer.red/guide/?a=1&b=2",
        ],
      });
      expect(capturedUrl).toBe("https://api.indexnow.org/indexnow");
      expect(capturedMethod).toBe("POST");
      expect(capturedBody).toEqual({
        host: "cook.sjer.red",
        key: INDEXNOW_KEY,
        keyLocation: `https://cook.sjer.red/${INDEXNOW_KEY}.txt`,
        urlList: [
          "https://cook.sjer.red/",
          "https://cook.sjer.red/guide/?a=1&b=2",
        ],
      });
    });
  });

  test("follows sitemap-index.xml across multiple child sitemaps", async () => {
    await withTempDist(async (distDir) => {
      await Bun.write(
        path.join(distDir, "sitemap-index.xml"),
        [
          '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
          "  <sitemap><loc>https://wiki.sjer.red/sitemap-0.xml</loc></sitemap>",
          "  <sitemap><loc>https://wiki.sjer.red/sitemap-1.xml</loc></sitemap>",
          "</sitemapindex>",
        ].join("\n"),
      );
      await Bun.write(
        path.join(distDir, "sitemap-0.xml"),
        "<urlset><url><loc>https://wiki.sjer.red/</loc></url></urlset>",
      );
      await Bun.write(
        path.join(distDir, "sitemap-1.xml"),
        "<urlset><url><loc>https://wiki.sjer.red/reference/web-stack/</loc></url></urlset>",
      );

      const urls = await collectIndexNowUrls(distDir, "https://wiki.sjer.red");
      expect(urls).toEqual([
        "https://wiki.sjer.red/",
        "https://wiki.sjer.red/reference/web-stack/",
      ]);
    });
  });

  test("falls back to the site root URL when no sitemap exists", async () => {
    await withTempDist(async (distDir) => {
      const urls = await collectIndexNowUrls(
        distDir,
        "https://statically-typed.com",
      );
      expect(urls).toEqual(["https://statically-typed.com"]);
    });
  });

  test.each([
    "https://beta.scout-for-lol.com",
    "https://stocks.sjer.red",
    "https://ppl.glitter-boys.com",
    "https://public.sjer.red",
  ])(
    "skips non-indexed host %s without making a network request",
    async (siteUrl) => {
      await withTempDist(async (distDir) => {
        let called = false;
        const mockFetch: IndexNowFetcher = async () => {
          called = true;
          return new Response(null, { status: 200 });
        };

        const result = await submitIndexNowUrls({
          siteUrl,
          distDir,
          fetchImpl: mockFetch,
        });
        expect(result.status).toBe("skipped");
        expect(called).toBe(false);
      });
    },
  );

  test("skips submission during dry-run", async () => {
    await withTempDist(async (distDir) => {
      let called = false;
      const mockFetch: IndexNowFetcher = async () => {
        called = true;
        return new Response(null, { status: 200 });
      };

      const result = await submitIndexNowUrls({
        siteUrl: "https://sjer.red",
        distDir,
        dryRun: true,
        fetchImpl: mockFetch,
      });
      expect(result).toEqual({
        status: "skipped",
        reason: "dry-run",
        host: "sjer.red",
        urls: [],
      });
      expect(called).toBe(false);
    });
  });

  test("returns failed without throwing on non-2xx responses or network errors", async () => {
    await withTempDist(async (distDir) => {
      const httpResult = await submitIndexNowUrls({
        siteUrl: "https://sjer.red",
        distDir,
        fetchImpl: http429Fetch,
      });
      expect(httpResult).toEqual({
        status: "failed",
        host: "sjer.red",
        reason: "HTTP 429",
        urls: ["https://sjer.red"],
      });

      const networkResult = await submitIndexNowUrls({
        siteUrl: "https://sjer.red",
        distDir,
        fetchImpl: networkErrorFetch,
      });
      expect(networkResult).toEqual({
        status: "failed",
        host: "sjer.red",
        reason: "network unreachable",
        urls: ["https://sjer.red"],
      });
    });
  });
});
