import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearProfileLocks } from "#core/profile-locks.ts";
import { HEADLESS, PROFILE, PromotionHarness } from "./promotion-harness.ts";

const isLock = (name: string) => name.startsWith("Singleton");
let dir = "";

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "browser-locks-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function lockAsAnotherHost(profileDir: string): Promise<void> {
  await mkdir(profileDir, { recursive: true });
  await symlink("browser-old-pod-398", path.join(profileDir, "SingletonLock"));
  await symlink("5556733095", path.join(profileDir, "SingletonCookie"));
  await symlink(
    path.join(dir, "keep"),
    path.join(profileDir, "SingletonSocket"),
  );
}

describe("profile locks", () => {
  it("removes only the locks", async () => {
    await writeFile(path.join(dir, "keep"), "socket target");
    const profiles = path.join(dir, "profiles");
    await lockAsAnotherHost(path.join(profiles, "held"));
    await writeFile(path.join(profiles, "held", "Cookies"), "login");
    await mkdir(path.join(profiles, "free"));
    await symlink(dir, path.join(profiles, "link"));

    expect(await clearProfileLocks(profiles)).toEqual(["held"]);
    expect(await readdir(path.join(profiles, "held"))).toEqual(["Cookies"]);
    expect(await readFile(path.join(dir, "keep"), "utf8")).toBe(
      "socket target",
    );
    expect(await clearProfileLocks(path.join(dir, "missing"))).toEqual([]);
  });

  // Linux Chrome refuses such a lock; macOS Chrome ignores it.
  it("lets a new pod open a profile the old pod left locked", async () => {
    const harness = await PromotionHarness.start();
    try {
      const profiles = path.join(harness.dir, "profiles");
      await lockAsAnotherHost(path.join(profiles, PROFILE));
      expect(await clearProfileLocks(profiles)).toEqual([PROFILE]);
      expect(
        await harness.call(`/v1/profiles/${PROFILE}/start`, { body: HEADLESS }),
      ).toMatchObject({ status: 200 });
    } finally {
      await harness.stop();
    }
  }, 60_000);

  it("closes every profile cleanly when the service is told to stop", async () => {
    const owner = Bun.spawn(
      ["bun", path.join(import.meta.dirname, "shutdown-owner.ts"), dir],
      { stdout: "pipe", stderr: "inherit", windowsHide: true },
    );
    const { value } = await owner.stdout.getReader().read();
    expect(new TextDecoder().decode(value)).toContain("ready");
    const profiles = path.join(dir, "profiles");
    const locks = async () => {
      const files = await readdir(profiles, { recursive: true });
      return files.filter((name) => isLock(path.basename(name)));
    };
    expect(await locks()).not.toEqual([]);
    owner.kill("SIGTERM");
    expect(await owner.exited).toBe(0);
    expect(await locks()).toEqual([]);
  }, 60_000);
});
