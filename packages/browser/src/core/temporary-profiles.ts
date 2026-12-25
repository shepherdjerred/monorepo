import { lstat, readlink, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { isTemporaryProfileName } from "#security/policy.ts";
import { BrowserOperationError } from "./types.ts";

const FileErrorSchema = z.object({ code: z.string() });

export function fileErrorCode(error: unknown): string | null {
  const parsed = FileErrorSchema.safeParse(error);
  return parsed.success ? parsed.data.code : null;
}

/** What is at `target` itself; a symlink is never followed. */
export async function inspectPath(
  target: string,
): Promise<"missing" | "directory" | "other"> {
  try {
    const found = await lstat(target);
    return found.isDirectory() ? "directory" : "other";
  } catch (error) {
    if (fileErrorCode(error) === "ENOENT") return "missing";
    throw error;
  }
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return fileErrorCode(error) !== "ESRCH";
  }
}

/**
 * Whether a Chrome process holds this profile directory. Chrome records its
 * holder as a `<host>-<pid>` symlink. A holder on another host cannot be
 * checked from here, so it counts as alive.
 */
export async function isProfileDirHeld(profileDir: string): Promise<boolean> {
  let holder: string;
  try {
    holder = await readlink(path.join(profileDir, "SingletonLock"));
  } catch (error) {
    if (fileErrorCode(error) === "ENOENT") return false;
    throw error;
  }
  const match = /^(?<host>.*)-(?<pid>\d+)$/u.exec(holder);
  if (match?.groups === undefined) return true;
  if (match.groups["host"] !== os.hostname()) return true;
  return processIsAlive(Number(match.groups["pid"]));
}

function profileInUse(name: string, holder: string): BrowserOperationError {
  return new BrowserOperationError({
    code: "profile_in_use",
    status: 409,
    message: `Profile "${name}" is ${holder}; stop it before deleting it`,
    retryable: true,
  });
}

export function profileMissing(name: string): BrowserOperationError {
  return new BrowserOperationError({
    code: "profile_not_found",
    status: 404,
    message: `Profile "${name}" not found`,
  });
}

/**
 * Deletes one anonymous profile. The name rule holds for every scope, so no
 * caller can remove a signed-in profile through this path.
 */
export async function deleteTemporaryProfileDir(options: {
  readonly profilesDir: string;
  readonly name: string;
  readonly state: "stopped" | "starting" | "running" | "stopping" | "deleting";
}): Promise<void> {
  const { name, state } = options;
  if (!isTemporaryProfileName(name)) {
    throw new BrowserOperationError({
      code: "profile_not_temporary",
      status: 400,
      message: `Profile "${name}" is not a temporary profile and cannot be deleted`,
    });
  }
  if (state !== "stopped") throw profileInUse(name, state);
  const target = path.join(options.profilesDir, name);
  const found = await inspectPath(target);
  if (found === "missing") throw profileMissing(name);
  const root = await realpath(options.profilesDir);
  if (
    found !== "directory" ||
    (await realpath(target)) !== path.join(root, name)
  ) {
    throw new BrowserOperationError({
      code: "profile_unsafe",
      status: 409,
      message: `Profile "${name}" is not a plain directory inside the profiles directory`,
    });
  }
  if (await isProfileDirHeld(target)) {
    throw profileInUse(name, "held by a browser process");
  }
  // rm unlinks symlinks it finds inside the profile and never follows them.
  await rm(target, { recursive: true });
  if ((await inspectPath(target)) !== "missing") {
    throw new Error(`Profile "${name}" is still present after deletion`);
  }
}
