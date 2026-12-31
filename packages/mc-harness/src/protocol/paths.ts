import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { currentInstance, instanceDirectory } from "./instance.ts";

// Filesystem layout for the session daemon. Everything is private to the user:
// the socket is chmod 0600 and sandbox records (which hold the bridge token)
// are written 0600.
/** Bootstrap path shared by one daemon and its clients; suite workers isolate their namespace. */
export const McDirectorySchema = z
  .string()
  .min(1)
  .refine(
    (value) =>
      path.isAbsolute(value) &&
      path.normalize(value) === value &&
      value !== path.parse(value).root,
    "Minecraft directory must be a normalized absolute directory",
  );
export const SHARED_DIR = McDirectorySchema.parse(
  Bun.env["TOOLKIT_MC_DIRECTORY"] ?? path.join(os.homedir(), ".toolkit", "mc"),
);
export const INSTANCE = currentInstance();
export const MC_DIR = instanceDirectory(SHARED_DIR, INSTANCE);
export const SOCKET_PATH = path.join(MC_DIR, "daemon.sock");
export const STATE_PATH = path.join(MC_DIR, "state.json");
export const LOGS_DIR = path.join(MC_DIR, "logs");
export const SANDBOXES_DIR = path.join(MC_DIR, "sandboxes");
export const CACHE_DIR = path.join(SHARED_DIR, "cache");
/**
 * One directory per documentation suite run, shared by every worktree. A run
 * has its own ID and daemon, and that daemon's socket path must stay within
 * 103 bytes, which a worktree's instance directory would exceed.
 */
export const SUITES_DIR = path.join(SHARED_DIR, "suites");
/** One directory per playtest run: report.json, events.jsonl, server.log, schematics. */
export const RUNS_DIR = path.join(MC_DIR, "runs");

/** One directory per real-client session: captures, client.log, commands.jsonl. */
export const CLIENTS_DIR = path.join(MC_DIR, "clients");

/** The Fabric preview client's Gradle project relative to the repository root. */
export const CLIENT_PROJECT = path.join("packages", "the-storm", "client");

/** Path of the playtest child entry point relative to the repository root. */
export const PLAYTEST_CHILD_ENTRY = path.join(
  "packages",
  "mc-harness",
  "src",
  "playtest",
  "child.ts",
);

/** Path of the daemon entry point relative to the repository root. */
export const DAEMON_ENTRY = path.join(
  "packages",
  "mc-harness",
  "src",
  "daemon",
  "main.ts",
);

/**
 * Bootstrap variable naming a deployed daemon runtime: a directory holding only
 * a bundled {@link DAEMON_ENTRY}. toolkit then never looks for a checkout, and
 * serves live tsmc only. `packages/iris-daemon/scripts` deploys one to `jobs`.
 */
export const RUNTIME_ROOT_ENV = "TOOLKIT_MC_RUNTIME_ROOT";

/** Build workflow CLI (`toolkit mc build …` runs it from source). */
export const BUILD_ENTRY = path.join(
  "packages",
  "mc-harness",
  "src",
  "build",
  "cli.ts",
);

export const CAPTURE_ENTRY = path.join(
  "packages",
  "mc-harness",
  "src",
  "capture",
  "cli.ts",
);

/** Journals of applies (promote) per target, for verify and undo. */
export const JOURNAL_DIR = path.join(MC_DIR, "journal");

/** Path of the built MCBridge plugin relative to the repository root. */
export const BRIDGE_JAR = path.join(
  "packages",
  "the-storm",
  "plugin",
  "bridge",
  "build",
  "libs",
  "MCBridge.jar",
);
export const BRIDGE_BUILD_COMMAND =
  "mise exec -- gradle -p packages/the-storm/plugin :bridge:assemble";

export const DEFAULT_DAEMON_TTL_SECONDS = 4 * 60 * 60;
export const DEFAULT_SANDBOX_TTL_SECONDS = 2 * 60 * 60;
