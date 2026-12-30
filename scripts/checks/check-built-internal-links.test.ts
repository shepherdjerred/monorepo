import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { checkBuiltInternalLinks } from "./check-built-internal-links.ts";

const checker = new URL("check-built-internal-links.ts", import.meta.url)
  .pathname;

async function withTempDist(
  run: (directory: string, dist: string) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(path.join(tmpdir(), "built-links-"));
  const dist = path.join(directory, "dist");
  await mkdir(dist, { recursive: true });
  try {
    await run(directory, dist);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

describe("check-built-internal-links", () => {
  test("the Storm build validates page and asset destinations at the site root", async () => {
    await withTempDist(async (directory, dist) => {
      await mkdir(path.join(dist, "world_downloads"), { recursive: true });
      await writeFile(
        path.join(dist, "world_downloads/index.html"),
        "<h1>Downloads</h1>",
      );
      await writeFile(path.join(dist, "icon.svg"), "<svg />");
      const index = path.join(dist, "index.html");
      await writeFile(
        index,
        '<a href="/world_downloads/?page=1#archive">Downloads</a><img src="/icon.svg"><a href="//example.test/">External</a>',
      );
      const run = async () => {
        const child = Bun.spawn(["bun", checker, "ts-mc-docs"], {
          cwd: directory,
          stdout: "pipe",
          stderr: "pipe",
          windowsHide: true,
        });
        const [exitCode, stdout, stderr] = await Promise.all([
          child.exited,
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
        ]);
        return { exitCode, stdout, stderr };
      };
      const valid = await run();
      expect(valid.exitCode).toBe(0);
      expect(valid.stdout).toContain(
        "checked 2 built internal page and asset links",
      );
      await writeFile(index, '<a href="/missing/">Missing</a>');
      const broken = await run();
      expect(broken.exitCode).not.toBe(0);
      expect(broken.stderr).toContain("index.html -> /missing/");
    });
  });

  test("validates docs/wiki internal links and fails on broken destinations", async () => {
    await withTempDist(async (_dir, dist) => {
      await mkdir(path.join(dist, "how-to/deploy"), { recursive: true });
      await writeFile(
        path.join(dist, "how-to/deploy/index.html"),
        "<h1>Deploy</h1>",
      );
      await writeFile(
        path.join(dist, "index.html"),
        '<a href="/how-to/deploy/">Deploy</a>',
      );
      const ok = await checkBuiltInternalLinks("docs/wiki", dist);
      expect(ok.checked).toBe(1);

      await writeFile(
        path.join(dist, "index.html"),
        '<a href="/how-to/nonexistent/">Broken</a>',
      );
      await expect(checkBuiltInternalLinks("docs/wiki", dist)).rejects.toThrow(
        "index.html -> /how-to/nonexistent/",
      );
    });
  });

  test("handles scout-for-lol/docs-site basePath and sibling routes while rejecting unknown paths", async () => {
    await withTempDist(async (_dir, dist) => {
      await mkdir(path.join(dist, "guides"), { recursive: true });
      await writeFile(path.join(dist, "guides/index.html"), "<h1>Guides</h1>");
      await writeFile(path.join(dist, "favicon.svg"), "<svg />");
      await writeFile(
        path.join(dist, "index.html"),
        '<link href="/docs/favicon.svg"><a href="/docs/guides/">Guides</a><a href="/app/login">App</a><a href="/privacy">Privacy</a><img src="/assets/scout/brand/emblem.svg">',
      );
      const ok = await checkBuiltInternalLinks("scout-for-lol/docs-site", dist);
      expect(ok.checked).toBe(2);

      // Broken link inside /docs base fails
      await writeFile(
        path.join(dist, "index.html"),
        '<a href="/docs/missing/">Missing</a>',
      );
      await expect(
        checkBuiltInternalLinks("scout-for-lol/docs-site", dist),
      ).rejects.toThrow("index.html -> /docs/missing/");

      // Unlisted path outside /docs base fails
      await writeFile(
        path.join(dist, "index.html"),
        '<a href="/unlisted-route">Unlisted</a>',
      );
      await expect(
        checkBuiltInternalLinks("scout-for-lol/docs-site", dist),
      ).rejects.toThrow("index.html -> /unlisted-route");
    });
  });

  test("handles scout-for-lol/frontend sibling prefixes and catches broken internal links", async () => {
    await withTempDist(async (_dir, dist) => {
      await mkdir(path.join(dist, "champions/aatrox"), { recursive: true });
      await writeFile(
        path.join(dist, "champions/aatrox/index.html"),
        "<h1>Aatrox</h1>",
      );
      await writeFile(
        path.join(dist, "index.html"),
        '<a href="/champions/aatrox/">Aatrox</a><a href="/docs/">Docs</a><a href="/app/login">Login</a>',
      );
      const ok = await checkBuiltInternalLinks("scout-for-lol/frontend", dist);
      expect(ok.checked).toBe(1);

      await writeFile(
        path.join(dist, "index.html"),
        '<a href="/champions/missing/">Broken</a>',
      );
      await expect(
        checkBuiltInternalLinks("scout-for-lol/frontend", dist),
      ).rejects.toThrow("index.html -> /champions/missing/");
    });
  });

  test("rejects unsupported site names", async () => {
    await withTempDist(async (_dir, dist) => {
      await expect(
        checkBuiltInternalLinks("unknown-site", dist),
      ).rejects.toThrow("Expected a supported site name");
    });
  });
});
