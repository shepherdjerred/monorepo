import { ScheduleOverlapPolicy } from "@temporalio/client";
import type { GuildProfile } from "#shared/discord-archive/guild-profile-registry.ts";
import { GUILD_PROFILES } from "#shared/discord-archive/guild-profiles.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { discordArchiveRequiredEnvironment } from "./discord-archive-schedule-environment.ts";
import {
  schedulesInNamespace,
  type ScheduleDefinition,
  type ScheduleSourceDefinition,
} from "#schedules/schedule-types.ts";

export function discordArchiveDailyScheduleId(guildKey: string): string {
  return `discord-archive-daily-${guildKey}`;
}

/** The daily capture schedule for one guild profile. */
export function discordArchiveDailySchedule(
  profile: GuildProfile,
): ScheduleSourceDefinition {
  const key = profile.key;
  return {
    id: discordArchiveDailyScheduleId(key),
    workflowType: "runDiscordArchiveDaily",
    args: [{ guild: key }],
    // The workflow and its child workflows run on the Workflow queue; the
    // dedicated archive queue enforces one Discord request at a time.
    timing: {
      kind: "cron" as const,
      expression: profile.dailyCron,
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "6 hours" as const,
    memo: `Daily Discord REST capture of ${key} with seven-day overlap and bounded full historical refreshes`,
    ...(profile.firstSnapshotApproved
      ? {}
      : {
          initialPauseNote:
            "Awaiting operator approval of first complete snapshot",
        }),
    requiredEnvironment: discordArchiveRequiredEnvironment(profile),
  };
}

/** One daily capture schedule per committed guild profile. */
export const DISCORD_ARCHIVE_SCHEDULES: ScheduleDefinition[] =
  schedulesInNamespace(
    "prod",
    GUILD_PROFILES.map((profile) => discordArchiveDailySchedule(profile)),
  );
