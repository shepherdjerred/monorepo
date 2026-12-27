import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runBrowserDoctor } from "#core/doctor.ts";
import {
  ChromiumAdapter,
  findChromeForTesting,
  findOwnedChrome,
} from "#engine/chromium.ts";
import { probeChromiumVersion } from "#engine/chromium-version.ts";

async function install(
  cache: string,
  revision: string,
  binary = "chrome-linux64/chrome",
): Promise<string> {
  const file = path.join(cache, revision, ...binary.split("/"));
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
  });

  it.each([
    ["Linux x64", "chrome-linux64/chrome"],
    ["Linux arm64", "chrome-linux-arm64/chrome"],
    [
      "macOS arm64",
      "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
    ],
    [
      "macOS x64",
      "chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
    ],
    ["Windows x64", "chrome-win64/chrome.exe"],
  ])("finds what setup installs on %s", async (_platform, binary) => {
    const installed = await install(dir, "chromium-1248", binary);
    expect(await findOwnedChrome(dir)).toBe(installed);
  });

  it("names the fix when no browser is installed", async () => {
    const report = await runBrowserDoctor({
      host: "test",
      binaryPath: null,
      binaryVersion: null,
      extensions: [],
      adapter: new ChromiumAdapter(),
      ensureSharedBrowser: () =>
        Promise.reject(new Error("doctor must not launch a browser")),
    });
    expect(report.ok).toBe(false);
    expect(report.checks).toHaveLength(1);
    expect(report.checks[0]?.detail).toContain("run `toolkit browser setup`");
  });

  it("reads the Windows version manifest instead of launching chrome.exe", async () => {
    const installed = await install(
      dir,
      "chromium-1248",
      "chrome-win64/chrome.exe",
    );
    await writeFile(
      path.join(path.dirname(installed), "156.0.8078.4.manifest"),
      "<assembly/>",
    );
    await writeFile(
      path.join(path.dirname(installed), "155.0.7000.1.manifest"),
      "<assembly/>",
    );
    expect(await probeChromiumVersion(installed, "win32")).toBe("156.0.8078.4");
  });
});
