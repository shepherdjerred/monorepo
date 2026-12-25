import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  findChromeForTesting,
  findOwnedChrome,
  legacyPinchtabBrowsersDir,
} from "#engine/chromium.ts";

async function install(cache: string, revision: string): Promise<string> {
  const file = path.join(cache, revision, "chrome-linux64", "chrome");
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, "");
  await chmod(file, 0o755);
  return file;
}

describe("browser discovery", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "browser-discovery-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("prefers our own folder and its newest revision to every other one", async () => {
    const owned = path.join(dir, "owned");
    const cache = path.join(dir, "cache");
    await install(cache, "chromium-1400");
    await install(owned, "chromium-999");
    const newest = await install(owned, "chromium-1248");
    await mkdir(path.join(owned, "ffmpeg-1011"));
    expect(await findOwnedChrome(owned)).toBe(newest);
    expect(
      await findChromeForTesting(owned, { PLAYWRIGHT_BROWSERS_PATH: cache }),
    ).toBe(newest);
  });

  it("does not count another tool's browser as ours", async () => {
    expect(await findOwnedChrome(path.join(dir, "missing"))).toBeNull();
    const legacy = legacyPinchtabBrowsersDir(dir, {
      LOCALAPPDATA: path.join(dir, "AppData"),
    });
    expect(legacy === null).toBe(process.platform === "linux");
    if (legacy !== null) expect(legacy).toContain("pinchtab");
  });
});
