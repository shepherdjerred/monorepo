import { readFile, stat } from "node:fs/promises";
import { expect, test } from "vitest";
import { parsePublicationRecord } from "@shepherdjerred/glitter-boys-launcher/publication";

const packageRoot = new URL("../", import.meta.url);
const output = new URL("dist/", packageRoot);
const gameRoutes = ["docs/iw4", "docs/t4", "docs/t5", "docs/t6", "docs/t7"];
const crossplayRoutes = [
  "docs/crossplay",
  "docs/crossplay/windows",
  "docs/crossplay/windows/bo3",
  "docs/crossplay/macos",
  "docs/crossplay/play-together",
];
const routes = ["docs", "docs/launcher", ...crossplayRoutes, ...gameRoutes];

test("the homepage stays separate from the docs", async () => {
  const html = await readFile(new URL("index.html", output), "utf8");
  expect(html).toMatch(/<h1[^>]*aria-label="Glitter Boys"/u);
  expect(html).not.toMatch(/href=["']\/docs\//u);
  expect(html).not.toContain("starlight");
  expect(html).toContain('aria-hidden="true"');
});

test("the Windows guide offers only a publicly verified release", async () => {
  const { release } = parsePublicationRecord(
    JSON.parse(
      await readFile(
        new URL("../glitter-boys-launcher/published-release.json", packageRoot),
        "utf8",
      ),
    ),
  );
  const html = await readFile(
    new URL("docs/launcher/index.html", output),
    "utf8",
  );
  if (release) {
    expect(html).toContain(release.installer.url);
    expect(html).toContain("Download for Windows");
    expect(html).toContain(`Version ${release.version}`);
  } else {
    expect(html).not.toContain('class="download"');
    expect(html).not.toContain("/launcher/releases/");
    expect(html).toContain("Ask Jerred for the Windows installer.");
  }
  const index = await readFile(new URL("docs/index.html", output), "utf8");
  expect(index).not.toContain("unsigned preview");
});

test("every guide builds as its own document with working docs navigation", async () => {
  for (const route of routes) {
    const html = await readFile(new URL(route + "/index.html", output), "utf8");
    expect(html).toContain("Glitter Boys");
    for (const target of routes) {
      expect(html).toContain('href="/' + target + '/"');
    }
    expect(html).not.toContain("Boii_Bypass_Checks");
  }
});

test("search, sitemap, and the 404 page are included", async () => {
  const pagefindStat = await stat(new URL("pagefind/pagefind.js", output));
  expect(pagefindStat.size).toBeGreaterThan(0);
  const sitemap = await readFile(new URL("sitemap-0.xml", output), "utf8");
  for (const route of routes) {
    expect(sitemap).toContain("https://glitter-boys.com/" + route + "/");
  }
  expect(await readFile(new URL("404.html", output), "utf8")).toMatch(
    /not found/iu,
  );
  const robots = await readFile(new URL("robots.txt", output), "utf8");
  expect(robots).toContain(
    "Sitemap: https://glitter-boys.com/sitemap-index.xml",
  );
  const faviconStat = await stat(new URL("favicon.ico", output));
  expect(faviconStat.size).toBeGreaterThan(0);
  const appleTouchIconStat = await stat(
    new URL("apple-touch-icon.png", output),
  );
  expect(appleTouchIconStat.size).toBeGreaterThan(0);
  const manifest = await readFile(new URL("site.webmanifest", output), "utf8");
  expect(manifest).toContain('"Glitter Boys"');
  const home = await readFile(new URL("index.html", output), "utf8");
  expect(home).toContain(
    '<link rel="canonical" href="https://glitter-boys.com/">',
  );
  expect(home).toContain('<meta property="og:title" content="Glitter Boys">');
});

test("every game guide has responsive screenshots with existing full-size assets", async () => {
  for (const route of gameRoutes) {
    const html = await readFile(new URL(route + "/index.html", output), "utf8");
    const figures = [
      ...html.matchAll(
        /<figure\b[^>]+class="guide-screenshot[^>]*>[\s\S]*?<\/figure>/gu,
      ),
    ];
    expect(figures.length, route).toBeGreaterThanOrEqual(2);
    for (const [figure] of figures) {
      expect(figure).toMatch(/<img\b[^>]+alt="[^"]+"/u);
      expect(figure).toContain("srcset=");
      expect(figure).toContain("<figcaption");
      expect(figure).toContain("Source:");
      const fullSize = /href="(\/_astro\/[^"]+)"/u.exec(figure)?.[1];
      expect(fullSize, route).toBeDefined();
      const asset = new URL("." + fullSize!, output);
      const assetStat = await stat(asset);
      expect(assetStat.size).toBeGreaterThan(0);
    }
  }
});
