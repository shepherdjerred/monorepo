import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  assertBuiltSiteHealth,
  validateBuiltSiteHealth,
} from "./check-built-site-health.ts";

const cliScript = new URL("check-built-site-health.ts", import.meta.url)
  .pathname;

async function writeValidCookSite(distDir: string): Promise<void> {
  await mkdir(distDir, { recursive: true });
  await writeFile(
    path.join(distDir, "robots.txt"),
    "User-agent: *\nAllow: /\n\nSitemap: https://cook.sjer.red/sitemap-index.xml\n",
  );
  await writeFile(
    path.join(distDir, "sitemap-index.xml"),
    `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <sitemap><loc>https://cook.sjer.red/sitemap-0.xml</loc></sitemap>
</sitemapindex>`,
  );
  await writeFile(
    path.join(distDir, "sitemap-0.xml"),
    `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://cook.sjer.red/</loc></url>
</urlset>`,
  );
  await writeFile(
    path.join(distDir, "index.html"),
    `<!doctype html>
<html lang="en">
  <head>
    <title>Cooklang Rich Preview</title>
    <meta name="description" content="Preview Cooklang recipes in Obsidian." />
    <link rel="canonical" href="https://cook.sjer.red/" />
    <meta property="og:title" content="Cooklang Rich Preview" />
    <meta property="og:description" content="Preview Cooklang recipes in Obsidian." />
    <meta name="twitter:card" content="summary_large_image" />
    <script type="application/ld+json">{"@context":"https://schema.org","@type":"SoftwareApplication","name":"Cooklang"}</script>
  </head>
  <body><h1>Cooklang</h1></body>
</html>`,
  );
  await writeFile(
    path.join(distDir, "404.html"),
    '<!doctype html><html><head><title>404</title><meta name="robots" content="noindex" /></head><body>Not found</body></html>',
  );
  await writeFile(path.join(distDir, "favicon.ico"), "ico-bytes");
  await writeFile(path.join(distDir, "apple-touch-icon.png"), "png-bytes");
}

describe("check-built-site-health", () => {
  test("passes a valid built site via API and CLI", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "built-health-valid-"));
    try {
      await writeValidCookSite(dir);
      await expect(
        assertBuiltSiteHealth("cook.sjer.red", dir),
      ).resolves.toBeUndefined();

      const child = Bun.spawn(["bun", cliScript, "cook.sjer.red", dir], {
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });
      const [exitCode, stdout] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
      ]);
      expect(exitCode).toBe(0);
      expect(stdout).toContain("cook.sjer.red");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("catches broken robots sitemap target, non-canonical sitemap URL, stray noindex, invalid JSON-LD, and missing 404 noindex", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "built-health-invalid-"));
    try {
      await writeValidCookSite(dir);
      await writeFile(
        path.join(dir, "robots.txt"),
        "User-agent: *\nAllow: /\nSitemap: https://cook.sjer.red/sitemap-index.xml\nSitemap: https://cook.sjer.red/missing-sitemap.xml\n",
      );
      await writeFile(
        path.join(dir, "sitemap-0.xml"),
        `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://wrong-host.example/</loc></url>
</urlset>`,
      );
      await writeFile(
        path.join(dir, "index.html"),
        `<!doctype html>
<html>
  <head>
    <title></title>
    <meta name="robots" content="noindex, nofollow" />
    <script type="application/ld+json">{bad json</script>
  </head>
</html>`,
      );
      await writeFile(
        path.join(dir, "404.html"),
        "<!doctype html><html><head><title>404</title></head></html>",
      );
      await writeFile(path.join(dir, "favicon.ico"), "");

      const errors = await validateBuiltSiteHealth("cook.sjer.red", dir);
      expect(errors).toEqual(
        expect.arrayContaining([
          expect.stringContaining("missing-sitemap.xml"),
          expect.stringContaining(
            "non-canonical URL https://wrong-host.example/",
          ),
          expect.stringContaining("non-empty <title>"),
          expect.stringContaining('non-empty <meta name="description">'),
          expect.stringContaining("stray noindex"),
          expect.stringContaining('<link rel="canonical">'),
          expect.stringContaining("non-empty og:title"),
          expect.stringContaining("non-empty twitter:card"),
          expect.stringContaining("invalid JSON"),
          expect.stringContaining(
            'dist/404.html must include <meta name="robots" content="noindex">',
          ),
          expect.stringContaining("dist/favicon.ico"),
        ]),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("validates manifest icon existence, llms files, and rootNoindex policy", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "built-health-manifest-"));
    try {
      await mkdir(dir, { recursive: true });
      await writeFile(
        path.join(dir, "robots.txt"),
        "User-agent: *\nAllow: /\nSitemap: https://wiki.sjer.red/sitemap-index.xml\n",
      );
      await writeFile(
        path.join(dir, "sitemap-index.xml"),
        "<sitemapindex><sitemap><loc>https://wiki.sjer.red/sitemap-0.xml</loc></sitemap></sitemapindex>",
      );
      await writeFile(
        path.join(dir, "sitemap-0.xml"),
        "<urlset><url><loc>https://wiki.sjer.red/</loc></url></urlset>",
      );
      await writeFile(
        path.join(dir, "index.html"),
        `<html><head>
          <title>Wiki</title>
          <meta name="description" content="Docs" />
          <link rel="canonical" href="https://wiki.sjer.red/" />
          <meta property="og:title" content="Wiki" />
          <meta property="og:description" content="Docs" />
          <meta name="twitter:card" content="summary_large_image" />
        </head></html>`,
      );
      await writeFile(path.join(dir, "404.html"), "<html>404</html>");
      await writeFile(path.join(dir, "favicon.ico"), "ico");
      await writeFile(path.join(dir, "apple-touch-icon.png"), "png");
      await writeFile(
        path.join(dir, "site.webmanifest"),
        JSON.stringify({ icons: [{ src: "/missing-icon-192.png" }] }),
      );

      const errors = await validateBuiltSiteHealth("wiki.sjer.red", dir);
      expect(errors).toEqual(
        expect.arrayContaining([
          expect.stringContaining("missing-icon-192.png"),
          expect.stringContaining("dist/llms.txt"),
          expect.stringContaining("dist/llms-full.txt"),
        ]),
      );

      const publicTsMcErrors = await validateBuiltSiteHealth(
        "public.ts-mc.net",
        dir,
      );
      expect(publicTsMcErrors).toEqual(
        expect.arrayContaining([
          expect.stringContaining("configured as rootNoindex"),
        ]),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
