import { resolveErrorsDsn } from "@shepherdjerred/bugsink-config/server";
import { ApplicationFailure, heartbeat } from "@temporalio/activity";
import { z } from "zod";
import { createFlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import {
  createForumConfig,
  forumFlagOptions,
  forumManifest,
  type Stage,
} from "./config.ts";
import {
  ForumAnnouncementResultSchema,
  ForumAnnouncementSchema,
  type ForumAnnouncementResult,
} from "./contracts.ts";
import { resolveTheme } from "@shepherdjerred/storm-theme";
import { updateMinecraftStatus } from "./minecraft.ts";
import { InvalidForumAnnouncementError, runPhp } from "./process.ts";
import { MAINTENANCE_MARKER } from "./maintenance.ts";
import { importForumErrors } from "./error-import.ts";
export function createMaintainStormForum(stage: Stage) {
  const config = createForumConfig(
    createFlagConfigSource(forumFlagOptions(stage)),
  );
  return async function maintainStormForum(): Promise<void> {
    const outcomes = await Promise.allSettled([
      updateMinecraftStatus(),
      maintainForum(),
    ]);
    const failures = outcomes.filter(
      (outcome) => outcome.status === "rejected",
    );
    if (failures.length > 0)
      throw new AggregateError(
        failures.map((failure) =>
          failure.reason instanceof Error
            ? failure.reason
            : new Error("Unknown housekeeping failure"),
        ),
        "Forum housekeeping failed",
      );
  };
  async function maintainForum(): Promise<void> {
    if (!(await Bun.file(MAINTENANCE_MARKER).exists())) {
      heartbeat("policy");
      const [registration, choice, calendarEnabled] = await Promise.all([
        config.value("registrationEnabled"),
        config.value("season"),
        config.value("calendarEnabled"),
      ]);
      await runPhp(
        [
          "cmd.php",
          "storm:policy",
          "--registration",
          registration ? "enabled" : "disabled",
          "--season",
          resolveTheme(choice, calendarEnabled, new Date()),
          "--selection",
          choice === "auto" ? "follow" : "fixed",
        ],
        "/app/forum",
        30_000,
      );
      heartbeat("jobs");
      await runPhp(["cmd.php", "xf:run-jobs", "--max-execution-time", "50"]);
    }
  }
}

export async function importStormForumErrors(stage: Stage): Promise<void> {
  if (await Bun.file(MAINTENANCE_MARKER).exists()) return;
  try {
    await importForumErrors({ stage, dsn: resolveErrorsDsn() });
  } catch (error) {
    throw new Error("Forum error import failed; will retry", { cause: error });
  }
}

const managedForums = new Set(
  forumManifest.nodes
    .filter((node) => node.type === "Forum")
    .map((node) => node.key),
);

/**
 * Builds the `storm:announce` invocation: the announcement travels as JSON on
 * stdin so message bodies never appear in argv or process listings.
 */
export function announceCommand(announcement: unknown): {
  args: string[];
  stdin: string;
} {
  const parsed = ForumAnnouncementSchema.safeParse(announcement);
  if (!parsed.success || !managedForums.has(parsed.data.node)) {
    // A malformed request is a caller bug; retrying cannot fix it.
    throw ApplicationFailure.nonRetryable(
      parsed.success
        ? `Unknown managed forum node: ${parsed.data.node}`
        : `Invalid forum announcement: ${z.prettifyError(parsed.error)}`,
      "InvalidForumAnnouncement",
    );
  }
  return {
    args: ["cmd.php", "storm:announce", "--publish", "--json"],
    stdin: JSON.stringify(parsed.data),
  };
}

/**
 * Publishes a keyed announcement once. Repeating a key (including Temporal
 * retries) returns the recorded thread with status `existing`.
 */
export async function publishForumAnnouncement(
  announcement: unknown,
): Promise<ForumAnnouncementResult> {
  const { args, stdin } = announceCommand(announcement);
  if (await Bun.file(MAINTENANCE_MARKER).exists()) {
    throw new Error("Forum maintenance is in progress; retry after release");
  }
  let stdout: string;
  try {
    stdout = await runPhp(args, "/app/forum", 30_000, stdin);
  } catch (error) {
    if (error instanceof InvalidForumAnnouncementError) {
      throw ApplicationFailure.nonRetryable(
        error.message,
        "InvalidForumAnnouncement",
      );
    }
    throw error;
  }
  const receipt = stdout.trim().split("\n").at(-1) ?? "";
  return ForumAnnouncementResultSchema.parse(JSON.parse(receipt));
}
