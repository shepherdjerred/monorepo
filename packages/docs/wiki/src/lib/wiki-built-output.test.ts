import { describe, expect, test } from "vitest";
import { wikiRedirects } from "./wiki-redirects.ts";

const output = new URL("../../dist/", import.meta.url);

async function attributes(
  route: string,
  selector: string,
  name: string,
): Promise<(string | null)[]> {
  const values: (string | null)[] = [];
  // Reading the built artifact is intentional: a missing build must fail.
  const html = await Bun.file(
    new URL(`${route.slice(1)}index.html`, output),
  ).text();
  await new HTMLRewriter()
    .on(selector, {
      element(element) {
        values.push(element.getAttribute(name));
      },
    })
    .transform(new Response(html))
    .text();
  return values;
}

describe("published wiki artifacts", () => {
  test("retains the original legacy route contract", () => {
    expect(wikiRedirects).toMatchObject({
      "/birmel": "/explanation/homelab/overview/",
      "/homelab/releases": "/explanation/homelab/release-safety/",
      "/how-this-wiki-works": "/explanation/how-this-wiki-works/",
      "/pr-fleet-controller": "/explanation/pr-fleet-authority-boundary/",
      "/temporal": "/explanation/temporal/overview/",
      "/temporal/schedules": "/reference/temporal-schedules/",
      "/temporal/workflows": "/reference/temporal-workflows/",
    });
  });

  test("does not mark the home page as unindexable", async () => {
    expect(await attributes("/", 'meta[name="robots"]', "content")).toEqual([]);
  });

  test("includes the workflow reference in the sitemap", async () => {
    expect(await Bun.file(new URL("sitemap-0.xml", output)).text()).toContain(
      "https://wiki.sjer.red/reference/temporal-workflows/",
    );
  });

  test("emits AI discovery files, markdown mirrors, favicons, and manifest", async () => {
    const llms = await Bun.file(new URL("llms.txt", output)).text();
    expect(llms).toContain("# Jerred's Systems Wiki");
    expect(llms).toContain("## Tutorials");
    expect(llms).toContain("## How-to guides");
    expect(llms).toContain("## Reference");
    expect(llms).toContain("## Explanation");
    expect(llms).toContain(
      "https://wiki.sjer.red/reference/temporal-workflows/",
    );
    expect(llms).toContain(
      "https://wiki.sjer.red/reference/temporal-workflows.md",
    );

    const llmsFull = await Bun.file(new URL("llms-full.txt", output)).text();
    expect(llmsFull).toContain("# Jerred's Systems Wiki — Full Corpus");
    expect(llmsFull).toContain(
      "https://wiki.sjer.red/reference/temporal-workflows/",
    );

    const sampleMirror = await Bun.file(
      new URL("reference/temporal-workflows.md", output),
    ).text();
    expect(sampleMirror).toContain(
      "Source: https://wiki.sjer.red/reference/temporal-workflows/",
    );
    expect(await Bun.file(new URL("index.md", output)).exists()).toBe(true);

    const faviconBytes = await Bun.file(
      new URL("favicon.ico", output),
    ).arrayBuffer();
    const touchIconBytes = await Bun.file(
      new URL("apple-touch-icon.png", output),
    ).arrayBuffer();
    expect(faviconBytes.byteLength).toBeGreaterThan(0);
    expect(touchIconBytes.byteLength).toBeGreaterThan(0);
    const manifest = await Bun.file(new URL("site.webmanifest", output)).text();
    expect(manifest).toContain("Jerred's Systems Wiki");
    expect(manifest).toContain("/icon-192.png");
    expect(manifest).toContain("/icon-512.png");
  });

  test.each(Object.entries(wikiRedirects))(
    "redirects %s to its canonical page",
    async (source, to) => {
      const from = source.endsWith("/") ? source : `${source}/`;
      expect(
        await attributes(from, 'meta[http-equiv="refresh"]', "content"),
      ).toEqual([`0;url=${to}`]);
      expect(await attributes(from, 'link[rel="canonical"]', "href")).toEqual([
        `https://wiki.sjer.red${to}`,
      ]);
      expect(
        await Bun.file(new URL(`${to.slice(1)}index.html`, output)).exists(),
      ).toBe(true);
    },
  );
});
