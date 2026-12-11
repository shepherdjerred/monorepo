import { describe, expect, test } from "vitest";
import type {
  BlueMapApp,
  BlueMapPlayerMarker,
} from "#src/engine/bluemap-contract.ts";
import {
  readFollowedPlayer,
  readPlayers,
} from "#src/engine/bluemap-readers.ts";
import {
  resolvePlayerName,
  UNKNOWN_PLAYER_NAME,
} from "#src/engine/player-name.ts";

const UUID = "3f1c2b6a-9d4e-4f7a-8b2c-1e5d6a7b8c9d";

function appWithMarkers(
  markers: readonly (readonly [string, BlueMapPlayerMarker])[],
  followingPlayer: BlueMapPlayerMarker | null = null,
): BlueMapApp {
  return {
    playerMarkerManager: { markers: new Map(markers) },
    mapViewer: { controlsManager: { controls: { data: { followingPlayer } } } },
  };
}

describe("player names", () => {
  test("keeps real names", () => {
    expect(resolvePlayerName(["Alice"], UUID)).toBe("Alice");
    expect(resolvePlayerName([undefined, " Bob "], UUID)).toBe("Bob");
  });

  test("treats missing, UUID-shaped, and UUID-equal names as Unknown player", () => {
    expect(resolvePlayerName([], UUID)).toBe(UNKNOWN_PLAYER_NAME);
    expect(resolvePlayerName([undefined, null, ""], UUID)).toBe(
      UNKNOWN_PLAYER_NAME,
    );
    expect(resolvePlayerName([UUID], null)).toBe(UNKNOWN_PLAYER_NAME);
    expect(resolvePlayerName([UUID.toUpperCase()], null)).toBe(
      UNKNOWN_PLAYER_NAME,
    );
    expect(resolvePlayerName([UUID.replaceAll("-", "")], null)).toBe(
      UNKNOWN_PLAYER_NAME,
    );
    expect(resolvePlayerName(["bm-player-x"], "bm-player-x")).toBe(
      UNKNOWN_PLAYER_NAME,
    );
  });

  test("falls through a UUID-shaped data name to the marker label", () => {
    expect(resolvePlayerName([UUID, undefined, "Carol"], UUID)).toBe("Carol");
  });
});

describe("BlueMap marker readers", () => {
  test("a marker whose name defaulted to its UUID reads as Unknown player", () => {
    const players = readPlayers(
      appWithMarkers([
        [`bm-player-${UUID}`, { data: { playerUuid: UUID, name: UUID } }],
        ["bm-player-alice", { data: { playerUuid: "alice", name: "Alice" } }],
      ]),
      "world",
    );
    expect(players.map((p) => p.name)).toEqual(["Alice", UNKNOWN_PLAYER_NAME]);
    expect(players.find((p) => p.name === UNKNOWN_PLAYER_NAME)?.uuid).toBe(
      UUID,
    );
  });

  test("a marker with no name at all reads as Unknown player, not its key", () => {
    const [player] = readPlayers(
      appWithMarkers([[`bm-player-${UUID}`, {}]]),
      "world",
    );
    expect(player?.name).toBe(UNKNOWN_PLAYER_NAME);
    expect(player?.uuid).toBe(`bm-player-${UUID}`);
  });

  test("the followed player's UUID-shaped name reads as Unknown player", () => {
    const marker: BlueMapPlayerMarker = { playerUuid: UUID, name: UUID };
    expect(readFollowedPlayer(appWithMarkers([], marker))).toEqual({
      uuid: UUID,
      name: UNKNOWN_PLAYER_NAME,
    });
    expect(readFollowedPlayer(appWithMarkers([]))).toEqual({
      uuid: null,
      name: null,
    });
  });
});
