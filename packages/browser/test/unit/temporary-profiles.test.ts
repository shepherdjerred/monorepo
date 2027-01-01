import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProfileGuard } from "#core/profile-guard.ts";
import {
  deleteTemporaryProfileDir,
  fileErrorCode,
  inspectPath,
  isProfileDirHeld,
  profileMissing,
} from "#core/temporary-profiles.ts";
import { BrowserOperationError } from "#core/types.ts";

const TEMP_PROFILE = "storm-public-12345678-1234-4123-8123-123456789abc";

describe("temporary-profiles and ProfileGuard", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), "browser-temp-profiles-"));
  });

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  it("extracts errno codes and inspects missing, directory, and file paths", async () => {
    expect(fileErrorCode({ code: "ENOENT" })).toBe("ENOENT");
    expect(fileErrorCode(new Error("plain"))).toBeNull();
    expect(fileErrorCode(null)).toBeNull();

    const dir = path.join(tmpDir, "a-dir");
    const file = path.join(tmpDir, "a-file");
    await mkdir(dir);
    await writeFile(file, "hi");

    expect(await inspectPath(path.join(tmpDir, "nope"))).toBe("missing");
    expect(await inspectPath(dir)).toBe("directory");
    expect(await inspectPath(file)).toBe("other");
  });

  it("detects profile lock ownership across missing, dead, live, remote, and malformed locks", async () => {
    const profileDir = path.join(tmpDir, TEMP_PROFILE);
    await mkdir(profileDir);
    const lockPath = path.join(profileDir, "SingletonLock");

    expect(await isProfileDirHeld(profileDir)).toBe(false);

    // Current process PID on current host is alive.
    await symlink(`${os.hostname()}-${String(process.pid)}`, lockPath);
    expect(await isProfileDirHeld(profileDir)).toBe(true);

    // Remote host is conservatively treated as alive.
    await rm(lockPath);
    await symlink("other-host.example-99999", lockPath);
    expect(await isProfileDirHeld(profileDir)).toBe(true);

    // Malformed lock target is conservatively treated as alive.
    await rm(lockPath);
    await symlink("not-a-valid-lock", lockPath);
    expect(await isProfileDirHeld(profileDir)).toBe(true);

    // Non-existent PID on this host is dead.
    await rm(lockPath);
    await symlink(`${os.hostname()}-99999999`, lockPath);
    expect(await isProfileDirHeld(profileDir)).toBe(false);
  });

  it("rejects deleting non-temporary, busy, missing, non-directory, or held profiles", async () => {
    await expect(
      deleteTemporaryProfileDir({
        profilesDir: tmpDir,
        name: "streambot",
        state: "stopped",
      }),
    ).rejects.toMatchObject({ code: "profile_not_temporary", status: 400 });

    await expect(
      deleteTemporaryProfileDir({
        profilesDir: tmpDir,
        name: TEMP_PROFILE,
        state: "running",
      }),
    ).rejects.toMatchObject({ code: "profile_in_use", status: 409 });

    await expect(
      deleteTemporaryProfileDir({
        profilesDir: tmpDir,
        name: TEMP_PROFILE,
        state: "stopped",
      }),
    ).rejects.toMatchObject({ code: "profile_not_found", status: 404 });

    // A regular file instead of a directory must fail as unsafe.
    const target = path.join(tmpDir, TEMP_PROFILE);
    await writeFile(target, "not-a-dir");
    await expect(
      deleteTemporaryProfileDir({
        profilesDir: tmpDir,
        name: TEMP_PROFILE,
        state: "stopped",
      }),
    ).rejects.toMatchObject({ code: "profile_unsafe", status: 409 });
    await rm(target);

    // A held directory must fail with profile_in_use.
    await mkdir(target);
    await symlink(
      `${os.hostname()}-${String(process.pid)}`,
      path.join(target, "SingletonLock"),
    );
    await expect(
      deleteTemporaryProfileDir({
        profilesDir: tmpDir,
        name: TEMP_PROFILE,
        state: "stopped",
      }),
    ).rejects.toMatchObject({ code: "profile_in_use", status: 409 });

    // Removing the lock allows deletion.
    await rm(path.join(target, "SingletonLock"));
    await deleteTemporaryProfileDir({
      profilesDir: tmpDir,
      name: TEMP_PROFILE,
      state: "stopped",
    });
    expect(await inspectPath(target)).toBe("missing");
  });

  it("coordinates stopping, starting, and deleting in ProfileGuard", async () => {
    const guard = new ProfileGuard(tmpDir);
    expect(guard.busyWith("streambot")).toBeNull();
    expect(profileMissing("foo")).toBeInstanceOf(BrowserOperationError);

    // Null profile name passes straight through.
    await guard.whileStopping(null, Promise.resolve());

    // whileStopping marks busy and beforeStart waits for completion.
    let releaseStop: (() => void) | undefined;
    const stopPromise = new Promise<void>((resolve) => {
      releaseStop = resolve;
    });
    const stopping = guard.whileStopping("streambot", stopPromise);
    expect(guard.busyWith("streambot")).toBe("stopping");

    let startFinished = false;
    const waitForStart = async () => {
      await guard.beforeStart("streambot");
      startFinished = true;
    };
    const starting = waitForStart();
    await Promise.resolve();
    expect(startFinished).toBe(false);

    releaseStop?.();
    await Promise.all([stopping, starting]);
    expect(startFinished).toBe(true);
    expect(guard.busyWith("streambot")).toBeNull();

    // Starting a missing temporary profile throws profile_not_found.
    await expect(guard.beforeStart(TEMP_PROFILE)).rejects.toMatchObject({
      code: "profile_not_found",
      status: 404,
    });

    // Existing temporary profile can be started and deleted via guard.
    const tempDir = path.join(tmpDir, TEMP_PROFILE);
    await mkdir(tempDir);
    await expect(guard.beforeStart(TEMP_PROFILE)).resolves.toBeUndefined();
    await guard.deleteTemporary(TEMP_PROFILE, "stopped");
    expect(await inspectPath(tempDir)).toBe("missing");
    expect(guard.busyWith(TEMP_PROFILE)).toBeNull();
  });
});
