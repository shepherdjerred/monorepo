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
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

// 2026-12-22T20:00:00Z = 12:00 America/Los_Angeles (inside 07:00-22:00 window)
const DAYTIME_TEST_EPOCH_MS = Date.UTC(2026, 11, 22, 20, 0, 0);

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
}) {
  const mediaCalls: { service: string; data: Record<string, unknown> }[] = [];
  const serviceCalls: string[] = [];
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
              : "docked";
        return Promise.resolve({ entity_id: entityId, state, attributes: {} });
      },
      getEntitiesInDomain: (domain: string): Promise<EntityState[]> =>
        Promise.resolve(
          domain === "media_player" ? [...options.mediaPlayers] : [],
        ),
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
        serviceCalls.push(`${domain}.${service}:${String(data["entity_id"])}`);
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

describe("welcomeHome", () => {
  test("groups available indoor Sonos speakers, avoids repeating the last playlist, and records memo", async () => {
    await environment.sleep(
      Math.max(0, DAYTIME_TEST_EPOCH_MS - (await environment.currentTimeMs())),
    );
    const lastPlayed = CHRISTMAS_ARRIVAL_PLAYLISTS[0]?.url ?? "";
    const { mediaCalls, serviceCalls, recentReads, memo } =
      await runWelcomeHomeTest({
        christmasEnabled: true,
        mediaPlayers: SAMPLE_MEDIA_PLAYERS,
        recentPlaylistUrls: [lastPlayed],
        failSpeakerOnVolumeSet: "media_player.guest_bathroom",
      });

    expect(recentReads).toBe(1);
    expect(serviceCalls).toContain("scene.turn_on:scene.living_room_bright");
    expect(
      mediaCalls
        .filter((call) => call.service === "unjoin")
        .map((call) => call.data["entity_id"]),
    ).toEqual(["media_player.bedroom", "media_player.master_bathroom"]);

    const volumeCalls = mediaCalls.filter(
      (call) => call.service === "volume_set",
    );
    expect(volumeCalls.map((call) => call.data["entity_id"])).toEqual([
      ...CHRISTMAS_ARRIVAL_SPEAKERS,
    ]);
    for (const call of volumeCalls) {
      expect(call.data["volume_level"]).toBe(CHRISTMAS_ARRIVAL_VOLUME);
    }

    expect(mediaCalls.find((call) => call.service === "join")).toEqual({
      service: "join",
      data: {
        entity_id: "media_player.living_room",
        group_members: [
          "media_player.bedroom",
          "media_player.master_bathroom",
          "media_player.record_player",
        ],
      },
    });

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

    expect(mediaCalls.find((call) => call.service === "shuffle_set")).toEqual({
      service: "shuffle_set",
      data: {
        entity_id: "media_player.living_room",
        shuffle: true,
      },
    });
  }, 60_000);

  test("skips Christmas arrival music and visibility query when the seasonal feature flag is disabled", async () => {
    const { mediaCalls, recentReads } = await runWelcomeHomeTest({
      christmasEnabled: false,
      mediaPlayers: SAMPLE_MEDIA_PLAYERS,
    });

    expect(mediaCalls).toEqual([]);
    expect(recentReads).toBe(0);
  }, 60_000);
});
