import path from "node:path";
import { isTemporaryProfileName } from "#security/policy.ts";
import {
  deleteTemporaryProfileDir,
  inspectPath,
  profileMissing,
} from "./temporary-profiles.ts";
import { BrowserOperationError } from "./types.ts";

/** Keeps a profile's start, stop, and deletion from overlapping. */
export class ProfileGuard {
  private readonly stops = new Map<string, Promise<void>>();
  private readonly deleting = new Set<string>();

  constructor(private readonly profilesDir: string) {}

  /** What is happening to a profile that Chrome is not running. */
  busyWith(name: string): "deleting" | "stopping" | null {
    if (this.deleting.has(name)) return "deleting";
    return this.stops.has(name) ? "stopping" : null;
  }

  /** Marks the profile as stopping until Chrome has let go of its files. */
  async whileStopping(
    name: string | null,
    closing: Promise<void>,
  ): Promise<void> {
    if (name === null) return closing;
    this.stops.set(name, closing);
    try {
      await closing;
    } finally {
      this.stops.delete(name);
    }
  }

  /** Waits for a stop under way, then checks that the profile may start. */
  async beforeStart(name: string): Promise<void> {
    await this.stops.get(name);
    if (this.deleting.has(name)) {
      throw new BrowserOperationError({
        code: "profile_in_use",
        status: 409,
        message: `Profile "${name}" is being deleted`,
      });
    }
    if (!isTemporaryProfileName(name)) return;
    // Starting an anonymous profile must not bring a deleted one back.
    const found = await inspectPath(path.join(this.profilesDir, name));
    if (found !== "directory") throw profileMissing(name);
  }

  async deleteTemporary(
    name: string,
    state: "stopped" | "starting" | "running" | "stopping" | "deleting",
  ): Promise<void> {
    const holdsName = state === "stopped";
    if (holdsName) this.deleting.add(name);
    try {
      await deleteTemporaryProfileDir({
        profilesDir: this.profilesDir,
        name,
        state,
      });
    } finally {
      if (holdsName) this.deleting.delete(name);
    }
  }
}
