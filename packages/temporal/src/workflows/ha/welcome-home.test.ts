import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { z } from "zod";
import { ApplicationFailure } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import type { EntityState } from "@shepherdjerred/home-assistant";
import {
  CHRISTMAS_ARRIVAL_PLAYLISTS,
  CHRISTMAS_ARRIVAL_SPEAKERS,
  CHRISTMAS_ARRIVAL_VOLUME,
  CHRISTMAS_PLAYLIST_MEMO_KEY,
} from "#shared/infra/christmas-music.ts";
import { HA_OPTIONAL_MEDIA_PLAYER_ERROR_TYPE } from "#shared/infra/ha-errors.ts";
import {
  ADAPTIVE_LIGHTING_SWITCHES,
  TV_ENTERTAINMENT_SENSOR,
} from "#shared/infra/hue-lighting.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";
import { losAngelesHour } from "./climate-policy.ts";

// Target Los Angeles local hours for daytime (inside 07:00-22:00) and quiet-hours tests.
const DAYTIME_LOCAL_HOUR = 12;
const QUIET_LOCAL_HOUR = 2;

const PlayMediaPayloadSchema = z.object({
  media_content_id: z.string(),
  media_content_type: z.string(),
});

const SAMPLE_MEDIA_PLAYERS: readonly EntityState[] = [
  {
    entity_id: "media_player.living_room",
    state: "idle",
    attributes: { group_members: ["media_player.living_room"] },
  },
  {
    entity_id: "media_player.bedroom",
    state: "paused",
    attributes: {
      group_members: ["media_player.bedroom", "media_player.master_bathroom"],
    },
  },
  {
    entity_id: "media_player.master_bathroom",
    state: "paused",
    attributes: {
      group_members: ["media_player.bedroom", "media_player.master_bathroom"],
    },
  },
  {
    entity_id: "media_player.guest_bathroom",
    state: "idle",
    attributes: { group_members: ["media_player.guest_bathroom"] },
  },
  {
    entity_id: "media_player.record_player",
    state: "idle",
    attributes: { group_members: ["media_player.record_player"] },
  },
  {
    entity_id: "media_player.rooftop",
    state: "unavailable",
    attributes: {},
  },
];

const SAMPLE_LIGHTS: readonly EntityState[] = [
  { entity_id: "light.bronze_lamp_upper", state: "off", attributes: {} },
  { entity_id: "light.bronze_lamp_middle", state: "off", attributes: {} },
  { entity_id: "light.bronze_lamp_lower", state: "off", attributes: {} },
  { entity_id: "light.signe_lamp", state: "unavailable", attributes: {} },
  {
    entity_id: "light.hue_play_gradient_lightstrip_1",
    state: "off",
    attributes: {},
  },
  { entity_id: "light.light_strip", state: "off", attributes: {} },
];

let environment: TestWorkflowEnvironment;
beforeAll(async () => {
  environment = await TestWorkflowEnvironment.createTimeSkipping();
}, 60_000);
afterAll(async () => {
  await environment.teardown();
});

async function runWelcomeHomeTest(options: {
  christmasEnabled: boolean;
  mediaPlayers: readonly EntityState[];
  recentPlaylistUrls?: readonly string[];
  failSpeakerOnVolumeSet?: string;
  firstArrival?: boolean;
  hueSyncActive?: boolean;
}) {
  const mediaCalls: { service: string; data: Record<string, unknown> }[] = [];
  const serviceCalls: {
    domain: string;
    service: string;
    data: Record<string, unknown>;
  }[] = [];
  let recentReads = 0;
  const workflowId = `welcome-home-${randomUUID()}`;
  const worker = await Worker.create({
    connection: environment.nativeConnection,
    taskQueue: TASK_QUEUES.HOME,
    workflowBundle: await workflowBundleFor(
      new URL("../index.ts", import.meta.url).pathname,
    ),
    activities: {
      getEntityState: (entityId: string): Promise<EntityState> => {
        const state =
          entityId === "person.jerred"
            ? "home"
            : entityId === "sun.sun"
              ? "above_horizon"
              : entityId === TV_ENTERTAINMENT_SENSOR
                ? options.hueSyncActive === true
                  ? "on"
                  : "off"
                : "docked";
        return Promise.resolve({ entity_id: entityId, state, attributes: {} });
      },
      getEntitiesInDomain: (domain: string): Promise<EntityState[]> => {
        if (domain === "media_player") {
          return Promise.resolve([...options.mediaPlayers]);
        }
        if (domain === "light") {
          return Promise.resolve([...SAMPLE_LIGHTS]);
        }
        return Promise.resolve([]);
      },
      isChristmasTreeEnabled: () => Promise.resolve(options.christmasEnabled),
      getRecentChristmasPlaylists: (): Promise<string[]> => {
        recentReads += 1;
        return Promise.resolve([...(options.recentPlaylistUrls ?? [])]);
      },
      callOptionalMediaPlayerService: (
        service: string,
        data: Record<string, unknown>,
      ): Promise<void> => {
        mediaCalls.push({ service, data });
        if (
          service === "volume_set" &&
          data["entity_id"] === options.failSpeakerOnVolumeSet
        ) {
          throw ApplicationFailure.nonRetryable(
            "speaker offline",
            HA_OPTIONAL_MEDIA_PLAYER_ERROR_TYPE,
          );
        }
        return Promise.resolve();
      },
      callService: (
        domain: string,
        service: string,
        data: Record<string, unknown>,
      ): Promise<void> => {
        serviceCalls.push({ domain, service, data });
        return Promise.resolve();
      },
      sendNotification: () => Promise.resolve(),
    },
  });

  await worker.runUntil(
    environment.client.workflow.execute("welcomeHome", {
      taskQueue: TASK_QUEUES.HOME,
      workflowId,
      args: [options.firstArrival ?? true],
    }),
  );

  const description = await environment.client.workflow
    .getHandle(workflowId)
    .describe();

  return { mediaCalls, serviceCalls, recentReads, memo: description.memo };
}

async function advanceToLosAngelesHour(targetHour: number): Promise<void> {
  // Advance forward relative to the test server's current clock (which starts
  // at wall-clock time) rather than sleeping to a hardcoded past epoch. Loop up
  // to twice so DST spring-forward / fall-back days still land on targetHour.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const now = await environment.currentTimeMs();
    const current = losAngelesHour(new Date(now));
    const deltaHours = (targetHour - current + 24) % 24;
    if (deltaHours === 0) return;
    await environment.sleep(deltaHours * 60 * 60 * 1000);
  }
}

describe("welcomeHome", () => {
  test("applies Adaptive Lighting to living room, groups Sonos speakers, and records playlist memo", async () => {
    await advanceToLosAngelesHour(DAYTIME_LOCAL_HOUR);
    const lastPlayed = CHRISTMAS_ARRIVAL_PLAYLISTS[0]?.url ?? "";
    const { mediaCalls, serviceCalls, recentReads, memo } =
      await runWelcomeHomeTest({
        christmasEnabled: true,
        mediaPlayers: SAMPLE_MEDIA_PLAYERS,
        recentPlaylistUrls: [lastPlayed],
        failSpeakerOnVolumeSet: "media_player.guest_bathroom",
      });

    expect(recentReads).toBe(1);
    expect(serviceCalls).toContainEqual({
      domain: "adaptive_lighting",
      service: "apply",
      data: {
        entity_id: ADAPTIVE_LIGHTING_SWITCHES.indoors,
        lights: [
          "light.bronze_lamp_upper",
          "light.bronze_lamp_middle",
          "light.bronze_lamp_lower",
        ],
        turn_on_lights: true,
        adapt_brightness: true,
        adapt_color: true,
        transition: 1,
      },
    });
    expect(serviceCalls).toContainEqual({
      domain: "adaptive_lighting",
      service: "apply",
      data: {
        entity_id: ADAPTIVE_LIGHTING_SWITCHES.tvAmbiance,
        lights: ["light.hue_play_gradient_lightstrip_1", "light.light_strip"],
        turn_on_lights: true,
        adapt_brightness: true,
        adapt_color: true,
        transition: 1,
      },
    });

    const volumeCalls = mediaCalls.filter(
      (call) => call.service === "volume_set",
    );
    expect(volumeCalls.map((call) => call.data["entity_id"])).toEqual([
      ...CHRISTMAS_ARRIVAL_SPEAKERS,
    ]);
    for (const call of volumeCalls) {
      expect(call.data["volume_level"]).toBe(CHRISTMAS_ARRIVAL_VOLUME);
    }

    const playCall = mediaCalls.find((call) => call.service === "play_media");
    expect(playCall?.data["entity_id"]).toBe("media_player.living_room");
    expect(playCall?.data["enqueue"]).toBe("replace");
    const media = PlayMediaPayloadSchema.parse(playCall?.data["media"]);
    expect(media.media_content_type).toBe("music");
    expect(CHRISTMAS_ARRIVAL_PLAYLISTS.map((p) => p.url)).toContain(
      media.media_content_id,
    );
    expect(media.media_content_id).not.toBe(lastPlayed);
    expect(memo?.[CHRISTMAS_PLAYLIST_MEMO_KEY]).toBe(media.media_content_id);
  }, 60_000);

  test("skips TV strips when Hue Sync is active and skips Christmas music when flag is disabled", async () => {
    const { mediaCalls, serviceCalls, recentReads } = await runWelcomeHomeTest({
      christmasEnabled: false,
      mediaPlayers: SAMPLE_MEDIA_PLAYERS,
      hueSyncActive: true,
    });

    expect(mediaCalls).toEqual([]);
    expect(recentReads).toBe(0);
    expect(
      serviceCalls.some(
        (call) =>
          call.data["entity_id"] === ADAPTIVE_LIGHTING_SWITCHES.tvAmbiance,
      ),
    ).toBe(false);
    expect(
      serviceCalls.some(
        (call) => call.data["entity_id"] === ADAPTIVE_LIGHTING_SWITCHES.indoors,
      ),
    ).toBe(true);
  }, 60_000);

  test("skips Christmas music during Los Angeles quiet hours", async () => {
    await advanceToLosAngelesHour(QUIET_LOCAL_HOUR);
    const { mediaCalls, recentReads } = await runWelcomeHomeTest({
      christmasEnabled: true,
      mediaPlayers: SAMPLE_MEDIA_PLAYERS,
    });

    expect(mediaCalls).toEqual([]);
    expect(recentReads).toBe(0);
  }, 60_000);
});
