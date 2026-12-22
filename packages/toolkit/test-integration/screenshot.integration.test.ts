import { describe, expect, test } from "vitest";
import { screenshotCommand } from "#commands/screenshot/screenshot.ts";
import { ensureBrowserDaemon } from "#lib/browser/spawn.ts";

/**
 * Full end-to-end: boots the lightest real package (stocks-sjer-red, a
 * plain Astro site) and drives the first-party `@shepherdjerred/browser`
 * AF_UNIX daemon to screenshot it.
 */
await ensureBrowserDaemon();

describe("toolkit screenshot (first-party browser daemon)", () => {
  test("screenshots stocks-sjer-red and produces a real PNG", async () => {
    const result = await screenshotCommand({ alias: "stocks-sjer-red" });

    expect(result.path).toMatch(/\.png$/);
    const file = Bun.file(result.path);
    expect(await file.exists()).toBe(true);
    const bytes = await file.arrayBuffer();
    const signature = new Uint8Array(bytes.slice(0, 8));
    expect([...signature]).toEqual([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);

    await file.delete();
  }, 120_000);
});
