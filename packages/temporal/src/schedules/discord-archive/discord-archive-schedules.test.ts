import { describe, expect, test } from "vitest";
import {
  GUILD_KEYS,
  resolveGuildProfile,
} from "#shared/discord-archive/guild-profiles.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { DELETED_SCHEDULES } from "#schedules/register-schedules.ts";
import { SCHEDULES } from "#schedules/schedule-definitions.ts";
import { buildScheduleState } from "#schedules/schedule-state.ts";
import {
  schedulesInNamespace,
  type ScheduleDefinition,
} from "#schedules/schedule-types.ts";
import { discordArchiveDailySchedule } from "./discord-archive-schedule-definitions.ts";

function findScheduleById(id: string): ScheduleDefinition {
  const schedule = SCHEDULES.find((candidate) => candidate.id === id);
  if (schedule === undefined) {
    throw new Error(`Missing schedule ${id}`);
  }
  return schedule;
}

function configuredEnvironment(
  schedule: ScheduleDefinition,
): Record<string, string> {
  return Object.fromEntries(
    (schedule.requiredEnvironment ?? []).map((name) => [name, "set"]),
  );
}

function unapprovedArchiveSchedule(): ScheduleDefinition {
  const [schedule] = schedulesInNamespace("prod", [
    discordArchiveDailySchedule({
      ...resolveGuildProfile("glitter-boys"),
      key: "new-guild",
      guildId: "1",
      firstSnapshotApproved: false,
    }),
  ]);
  if (schedule === undefined) throw new Error("schedule was not built");
  return schedule;
}

describe("Discord archive schedules", () => {
  test("retires the single-guild Glitter corpus schedule and workflow types", () => {
    expect(
      SCHEDULES.some((schedule) => schedule.id === "glitter-corpus-daily"),
    ).toBe(false);
    expect(DELETED_SCHEDULES).toContainEqual({
      id: "glitter-corpus-daily",
      namespace: "prod",
    });
    for (const workflowType of [
      "runGlitterCorpusDaily",
      "runGlitterCorpusInventory",
      "runGlitterCorpusBackfill",
      "runGlitterCorpusChannelBackfill",
      "runGlitterCorpusChannelOverlap",
    ]) {
      expect(
        SCHEDULES.some((schedule) => schedule.workflowType === workflowType),
      ).toBe(false);
    }
  });

  test("declares exactly one daily schedule per guild profile", () => {
    const archiveSchedules = SCHEDULES.filter((schedule) =>
      schedule.id.startsWith("discord-archive-daily-"),
    );
    expect(archiveSchedules.map((schedule) => schedule.id).toSorted()).toEqual(
      GUILD_KEYS.map((key) => `discord-archive-daily-${key}`).toSorted(),
    );
    for (const schedule of archiveSchedules) {
      const key = schedule.id.slice("discord-archive-daily-".length);
      expect(schedule.workflowType).toBe("runDiscordArchiveDaily");
      expect(schedule.args).toEqual([{ guild: key }]);
    }
  });

  test("Glitter Boys keeps the Workflow queue, cron and timeout and stays approved", () => {
    const schedule = findScheduleById("discord-archive-daily-glitter-boys");
    expect(schedule.taskQueue).toBe(TASK_QUEUES.WORKFLOWS);
    expect(schedule.timing).toEqual({
      kind: "cron",
      expression: "15 4 * * *",
      timezone: "America/Los_Angeles",
    });
    expect(schedule.workflowExecutionTimeout).toBe("6 hours");
    expect(schedule.args).toEqual([{ guild: "glitter-boys" }]);
    const paused = buildScheduleState(schedule, {});
    expect(paused.paused).toBe(true);
    expect(paused.note).toContain("GLITTER_DISCORD_TOKEN");

    expect(schedule.initialPauseNote).toBeUndefined();
    const configured = configuredEnvironment(schedule);
    expect(buildScheduleState(schedule, configured)).toEqual({
      paused: false,
    });
  });

  test("TSMC registers paused awaiting first-snapshot approval even when configured", () => {
    const schedule = findScheduleById("discord-archive-daily-tsmc");
    expect(schedule.workflowType).toBe("runDiscordArchiveDaily");
    expect(schedule.args).toEqual([{ guild: "tsmc" }]);
    expect(schedule.taskQueue).toBe(TASK_QUEUES.WORKFLOWS);
    // Staggered after Glitter's 04:15 run; the archive worker runs one
    // activity at a time.
    expect(schedule.timing).toEqual({
      kind: "cron",
      expression: "15 5 * * *",
      timezone: "America/Los_Angeles",
    });
    expect(schedule.initialPauseNote).toBe(
      "Awaiting operator approval of first complete snapshot",
    );
    expect(schedule.requiredEnvironment).toEqual([
      "STORM_DISCORD_BOT_TOKEN",
      "DISCORD_ARCHIVE_S3_BUCKET",
      "DISCORD_ARCHIVE_S3_ENDPOINT",
      "DISCORD_ARCHIVE_S3_ACCESS_KEY_ID",
      "DISCORD_ARCHIVE_S3_SECRET_ACCESS_KEY",
      "ANALYTICS_URL",
      "ANALYTICS_INTERNAL_TOKEN",
    ]);
    expect(
      buildScheduleState(schedule, configuredEnvironment(schedule)),
    ).toEqual({
      paused: true,
      note: "Awaiting operator approval of first complete snapshot",
    });
  });

  test("requires the profile's token and bucket plus the shared storage environment", () => {
    const schedule = findScheduleById("discord-archive-daily-glitter-boys");
    expect(schedule.requiredEnvironment).toEqual([
      "GLITTER_DISCORD_TOKEN",
      "GLITTER_CORPUS_S3_BUCKET",
      "DISCORD_ARCHIVE_S3_ENDPOINT",
      "DISCORD_ARCHIVE_S3_ACCESS_KEY_ID",
      "DISCORD_ARCHIVE_S3_SECRET_ACCESS_KEY",
      "DISCORD_ARCHIVE_S3_BUCKET",
    ]);
    expect(schedule.requiredPresentEnvironment).toBeUndefined();
    const configured = configuredEnvironment(schedule);
    delete configured["DISCORD_ARCHIVE_S3_BUCKET"];
    expect(buildScheduleState(schedule, configured)).toEqual({
      paused: true,
      note: "Paused automatically until required Glitter corpus credentials are configured: DISCORD_ARCHIVE_S3_BUCKET",
    });
  });

  test("lets the gateway preserve remote-worker approval state without credentials", () => {
    const schedule = unapprovedArchiveSchedule();
    expect(buildScheduleState(schedule, {}, undefined, false)).toEqual({
      paused: true,
      note: "Awaiting operator approval of first complete snapshot",
    });
  });

  test("preserves an operator pause after configuration", () => {
    const schedule = unapprovedArchiveSchedule();
    const configured = configuredEnvironment(schedule);
    expect(
      buildScheduleState(schedule, configured, {
        paused: true,
        note: "manual safety hold",
      }),
    ).toEqual({ paused: true, note: "manual safety hold" });
  });

  test("moves the configuration pause to the explicit approval hold", () => {
    const schedule = unapprovedArchiveSchedule();
    const configured = configuredEnvironment(schedule);
    expect(
      buildScheduleState(schedule, configured, {
        paused: true,
        note: "Paused automatically until required Glitter corpus credentials are configured: GLITTER_DISCORD_TOKEN",
      }),
    ).toEqual({
      paused: true,
      note: "Awaiting operator approval of first complete snapshot",
    });
  });

  test("preserves an operator unpause after the first snapshot", () => {
    const schedule = unapprovedArchiveSchedule();
    const configured = configuredEnvironment(schedule);
    expect(
      buildScheduleState(schedule, configured, {
        paused: false,
      }),
    ).toEqual({ paused: false });
  });
});
