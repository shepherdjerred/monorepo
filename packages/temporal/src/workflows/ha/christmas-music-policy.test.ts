import { describe, expect, test } from "vitest";
import type { EntityState } from "@shepherdjerred/home-assistant";
import {
  CHRISTMAS_ARRIVAL_PLAYLISTS,
  CHRISTMAS_ARRIVAL_SPEAKERS,
} from "#shared/infra/christmas-music.ts";
import {
  christmasPlaylistWeights,
  pickChristmasArrivalPlaylist,
  planChristmasArrivalMusic,
} from "./christmas-music-policy.ts";

function speaker(
  entityId: string,
  state = "idle",
  attributes: Record<string, unknown> = {},
): EntityState {
  return {
    entity_id: entityId,
    state,
    attributes,
  };
}

describe("pickChristmasArrivalPlaylist", () => {
  test("maps random values uniformly across all 10 playlists when no history exists", () => {
    expect(CHRISTMAS_ARRIVAL_PLAYLISTS).toHaveLength(10);
    expect(pickChristmasArrivalPlaylist(0, [])).toEqual(
      CHRISTMAS_ARRIVAL_PLAYLISTS[0],
    );
    expect(pickChristmasArrivalPlaylist(0.9999, [])).toEqual(
      CHRISTMAS_ARRIVAL_PLAYLISTS[9],
    );
    expect(pickChristmasArrivalPlaylist(Number.NaN, [])).toEqual(
      CHRISTMAS_ARRIVAL_PLAYLISTS[0],
    );
  });

  test("assigns zero weight to the most recent play, linear recency weight to older plays, and highest weight to unplayed playlists", () => {
    const urls = CHRISTMAS_ARRIVAL_PLAYLISTS.map((p) => p.url);
    const weights = christmasPlaylistWeights([
      urls[2] ?? "",
      urls[5] ?? "",
      urls[2] ?? "", // duplicate older play ignored
      "https://music.apple.com/us/playlist/removed/pl.000",
      urls[0] ?? "",
    ]);

    expect(weights).toEqual([2, 20, 0, 20, 20, 1, 20, 20, 20, 20]);
    // Most recent playlist (index 2) is never picked back-to-back.
    for (let step = 0; step < 50; step += 1) {
      const picked = pickChristmasArrivalPlaylist(step / 50, [urls[2] ?? ""]);
      expect(picked.url).not.toBe(urls[2]);
    }
  });

  test("after a full cycle, least-recently-played playlists carry the highest weight", () => {
    // History newest-first: playlist 0 played last, playlist 9 played longest ago.
    const recentNewestFirst = CHRISTMAS_ARRIVAL_PLAYLISTS.map((p) => p.url);
    const weights = christmasPlaylistWeights(recentNewestFirst);
    expect(weights).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    // Sum = 45: threshold 0 picks index 1 (weight 1), top 9/45 (= 20%) picks index 9.
    expect(pickChristmasArrivalPlaylist(0, recentNewestFirst)).toEqual(
      CHRISTMAS_ARRIVAL_PLAYLISTS[1],
    );
    expect(pickChristmasArrivalPlaylist(0.81, recentNewestFirst)).toEqual(
      CHRISTMAS_ARRIVAL_PLAYLISTS[9],
    );
  });

  test("every playlist URL matches Apple Music playlist share link format", () => {
    for (const playlist of CHRISTMAS_ARRIVAL_PLAYLISTS) {
      expect(playlist.url).toMatch(
        /^https:\/\/music\.apple\.com\/us\/playlist\/[^/]+\/pl\.[-a-zA-Z0-9]+$/,
      );
    }
  });
});

describe("planChristmasArrivalMusic", () => {
  const allIndoorIdle: EntityState[] = [
    ...CHRISTMAS_ARRIVAL_SPEAKERS.map((id) =>
      speaker(id, "idle", { group_members: [id] }),
    ),
    speaker("media_player.rooftop", "unavailable"),
    speaker("media_player.living_room_television", "unavailable"),
  ];

  test("plans playback across all available indoor speakers during daytime first arrival", () => {
    const plan = planChristmasArrivalMusic({
      firstArrival: true,
      enabled: true,
      localHour: 17,
      mediaPlayers: allIndoorIdle,
      recentPlaylistUrls: [],
      randomValue: 0.35,
    });
    expect(plan).toEqual({
      kind: "play",
      playlist: CHRISTMAS_ARRIVAL_PLAYLISTS[3],
      speakers: [...CHRISTMAS_ARRIVAL_SPEAKERS],
      speakersToUnjoin: [],
    });
  });

  test("marks pre-grouped indoor speakers for unjoin and excludes unavailable/TV speakers", () => {
    const plan = planChristmasArrivalMusic({
      firstArrival: true,
      enabled: true,
      localHour: 12,
      mediaPlayers: [
        speaker("media_player.living_room", "idle", { source: "TV" }),
        speaker("media_player.bedroom", "paused", {
          group_members: [
            "media_player.bedroom",
            "media_player.master_bathroom",
          ],
        }),
        speaker("media_player.master_bathroom", "paused", {
          group_members: [
            "media_player.bedroom",
            "media_player.master_bathroom",
          ],
        }),
        speaker("media_player.guest_bathroom", "unavailable"),
        speaker("media_player.record_player", "idle", {
          group_members: ["media_player.record_player"],
        }),
      ],
      recentPlaylistUrls: [],
      randomValue: 0,
    });
    expect(plan).toEqual({
      kind: "play",
      playlist: CHRISTMAS_ARRIVAL_PLAYLISTS[0],
      speakers: [
        "media_player.bedroom",
        "media_player.master_bathroom",
        "media_player.record_player",
      ],
      speakersToUnjoin: [
        "media_player.bedroom",
        "media_player.master_bathroom",
      ],
    });
  });

  test("skips when not first arrival, disabled, quiet hours, or media already playing", () => {
    expect(
      planChristmasArrivalMusic({
        firstArrival: false,
        enabled: true,
        localHour: 12,
        mediaPlayers: allIndoorIdle,
        recentPlaylistUrls: [],
        randomValue: 0,
      }),
    ).toEqual({ kind: "skip", reason: "not-first-arrival" });

    expect(
      planChristmasArrivalMusic({
        firstArrival: true,
        enabled: false,
        localHour: 12,
        mediaPlayers: allIndoorIdle,
        recentPlaylistUrls: [],
        randomValue: 0,
      }),
    ).toEqual({ kind: "skip", reason: "disabled" });

    expect(
      planChristmasArrivalMusic({
        firstArrival: true,
        enabled: true,
        localHour: 22,
        mediaPlayers: allIndoorIdle,
        recentPlaylistUrls: [],
        randomValue: 0,
      }),
    ).toEqual({ kind: "skip", reason: "quiet-hours" });

    expect(
      planChristmasArrivalMusic({
        firstArrival: true,
        enabled: true,
        localHour: 6,
        mediaPlayers: allIndoorIdle,
        recentPlaylistUrls: [],
        randomValue: 0,
      }),
    ).toEqual({ kind: "skip", reason: "quiet-hours" });

    expect(
      planChristmasArrivalMusic({
        firstArrival: true,
        enabled: true,
        localHour: 15,
        mediaPlayers: [
          ...allIndoorIdle.slice(1),
          speaker("media_player.living_room", "playing"),
        ],
        recentPlaylistUrls: [],
        randomValue: 0,
      }),
    ).toEqual({ kind: "skip", reason: "media-already-playing" });
  });

  test("skips when no indoor speakers are available", () => {
    expect(
      planChristmasArrivalMusic({
        firstArrival: true,
        enabled: true,
        localHour: 15,
        mediaPlayers: [speaker("media_player.rooftop", "idle")],
        recentPlaylistUrls: [],
        randomValue: 0,
      }),
    ).toEqual({ kind: "skip", reason: "no-available-speakers" });
  });
});
