import { NativeConnection, Worker } from "@temporalio/worker";
import * as Sentry from "@sentry/bun";
import { privateServerErrorOptions } from "@shepherdjerred/bugsink-config/server";
import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import { z } from "zod";
import { forumManifest, StageSchema } from "./config.ts";
import { assembleBundle, releaseForum } from "./release.ts";
import {
  createMaintainStormForum,
  importStormForumErrors,
  publishForumAnnouncement,
} from "./activities.ts";
import { recoverForumRelease } from "./recovery.ts";
import { reportForumActivity } from "./activity-reporting.ts";
import type { StormForumActivities } from "./contracts.ts";
const command = z.enum(["assemble", "release", "worker"]).parse(Bun.argv[2]);
switch (command) {
  case "assemble": {
    await assembleBundle();

    break;
  }
  case "release": {
    await ((Bun.env["FORUM_RECOVERY_INTENT_ID"] ?? "").length > 0
      ? recoverForumRelease()
      : releaseForum(StageSchema.parse(Bun.env["STORM_FORUM_STAGE"])));

    break;
  }
  case "worker": {
    Sentry.init(
      privateServerErrorOptions(
        Bun.env["STORM_FORUM_STAGE"] ?? "unknown",
        "Forum activity error (details redacted)",
      ),
    );
    const env = z
      .object({
        STORM_FORUM_STAGE: StageSchema,
        TEMPORAL_ADDRESS: z.string().min(1),
        TEMPORAL_NAMESPACE: z.literal("prod"),
      })
      .parse(Bun.env);
    await initFeatureFlags();
    const connection = await NativeConnection.connect({
      address: env.TEMPORAL_ADDRESS,
    });
    try {
      const maintain = createMaintainStormForum(env.STORM_FORUM_STAGE);
      const worker = await Worker.create({
        connection,
        namespace: env.TEMPORAL_NAMESPACE,
        taskQueue: forumManifest.stages[env.STORM_FORUM_STAGE].taskQueue,
        activities: {
          importStormForumErrors: () =>
            reportForumActivity(
              () => importStormForumErrors(env.STORM_FORUM_STAGE),
              (error) => {
                Sentry.captureException(error);
              },
            ),
          maintainStormForum: () =>
            reportForumActivity(maintain, (error) => {
              Sentry.captureException(error);
            }),
          publishForumAnnouncement: (announcement: unknown) =>
            reportForumActivity(
              () => publishForumAnnouncement(announcement),
              (error) => {
                Sentry.captureException(error);
              },
            ),
        } satisfies StormForumActivities,
        maxConcurrentActivityTaskExecutions: 1,
      });
      await worker.run();
    } finally {
      await connection.close();
      await shutdownFeatureFlags();
      await Sentry.close(2000);
    }

    break;
  }
  default: {
    throw new Error("Usage: cli.ts assemble | release | worker");
  }
}
