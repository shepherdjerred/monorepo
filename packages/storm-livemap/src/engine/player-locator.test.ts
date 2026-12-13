import { describe, expect, test, vi } from "vitest";
import type { OnlinePlayer } from "#src/engine/livemap-contract.ts";
import {
  clearRememberedIdentity,
  fetchLocateMe,
  hasExplicitCoordinateHash,
  parseUrlPlayerQuery,
  readRememberedIdentity,
  REMEMBERED_IDENTITY_KEY,
  resolveLocateDecision,
  saveRememberedIdentity,
} from "#src/engine/player-locator.ts";

const ALICE: OnlinePlayer = {
  uuid: "aaaa-1111",
  name: "Alice",
  foreign: false,
  mapId: "world",
  position: { x: 10, y: 64, z: 20 },
  headUrl: "",
};

const BOB: OnlinePlayer = {
  uuid: "bbbb-2222",
  name: "Bob",
  foreign: true,
  mapId: "frontier",
  position: { x: 200, y: 70, z: -50 },
  headUrl: "",
};

describe("player-locator URL & hash parsing", () => {
  test("detects explicit coordinate hashes vs empty or world-only hashes", () => {
    expect(
      hasExplicitCoordinateHash("#world:68:69:66:200:0:0:0:0:perspective"),
    ).toBe(true);
    expect(hasExplicitCoordinateHash("#frontier:-120:65:450")).toBe(true);
    expect(hasExplicitCoordinateHash("")).toBe(false);
    expect(hasExplicitCoordinateHash("#")).toBe(false);
    expect(hasExplicitCoordinateHash("#creative")).toBe(false);
  });

  test("parses ?follow= (autoFollow) and ?player= (center) queries", () => {
    expect(parseUrlPlayerQuery("?follow=Alice")).toEqual({
      target: "Alice",
      autoFollow: true,
    });
    expect(parseUrlPlayerQuery("?player=Bob")).toEqual({
      target: "Bob",
      autoFollow: false,
    });
    expect(parseUrlPlayerQuery("?foo=bar")).toBeNull();
  });
});

describe("player-locator 4-tier cascade", () => {
  test("Tier 1 (?follow=) wins over all lower tiers and starts Follow immediately", () => {
    const decision = resolveLocateDecision({
      onlinePlayers: [ALICE, BOB],
      urlQuery: { target: "Bob", autoFollow: true },
      remembered: { uuid: ALICE.uuid, name: ALICE.name },
      verifiedMinecraftName: ALICE.name,
      ipMatches: [{ uuid: ALICE.uuid, name: ALICE.name }],
      hasCoordinateHash: true,
      optedOut: true,
    });

    expect(decision).toEqual({
      kind: "matched",
      tier: "query",
      player: BOB,
      action: "follow",
    });
  });

  test("Tier 2 (remembered localStorage) beats Tier 3 (forum) and Tier 4 (IP)", () => {
    const decision = resolveLocateDecision({
      onlinePlayers: [ALICE, BOB],
      urlQuery: null,
      remembered: { uuid: BOB.uuid, name: BOB.name },
      verifiedMinecraftName: ALICE.name,
      ipMatches: [{ uuid: ALICE.uuid, name: ALICE.name }],
      hasCoordinateHash: false,
      optedOut: false,
    });

    expect(decision).toEqual({
      kind: "matched",
      tier: "remembered",
      player: BOB,
      action: "center",
    });
  });

  test("Tier 3 (verified Minecraft name) beats Tier 4 (IP)", () => {
    const decision = resolveLocateDecision({
      onlinePlayers: [ALICE, BOB],
      urlQuery: null,
      remembered: null,
      verifiedMinecraftName: "alice",
      ipMatches: [{ uuid: BOB.uuid, name: BOB.name }],
      hasCoordinateHash: false,
      optedOut: false,
    });

    expect(decision).toEqual({
      kind: "matched",
      tier: "forum",
      player: ALICE,
      action: "center",
    });
  });

  test("Tier 4 (single IP match) auto-centers on fresh visit", () => {
    const decision = resolveLocateDecision({
      onlinePlayers: [ALICE, BOB],
      urlQuery: null,
      remembered: null,
      verifiedMinecraftName: null,
      ipMatches: [{ uuid: ALICE.uuid, name: ALICE.name }],
      hasCoordinateHash: false,
      optedOut: false,
    });

    expect(decision).toEqual({
      kind: "matched",
      tier: "ip",
      player: ALICE,
      action: "center",
    });
  });

  test("never yanks camera when visitor opened an explicit #map:x:y:z hash", () => {
    const decision = resolveLocateDecision({
      onlinePlayers: [ALICE],
      urlQuery: null,
      remembered: null,
      verifiedMinecraftName: null,
      ipMatches: [{ uuid: ALICE.uuid, name: ALICE.name }],
      hasCoordinateHash: true,
      optedOut: false,
    });

    expect(decision).toEqual({
      kind: "matched",
      tier: "ip",
      player: ALICE,
      action: "indicator-only",
    });
  });

  test("Tier 4 (2+ IP matches on shared Wi-Fi) returns disambiguate instead of guessing", () => {
    const decision = resolveLocateDecision({
      onlinePlayers: [ALICE, BOB],
      urlQuery: null,
      remembered: null,
      verifiedMinecraftName: null,
      ipMatches: [
        { uuid: ALICE.uuid, name: ALICE.name },
        { uuid: BOB.uuid, name: BOB.name },
      ],
      hasCoordinateHash: false,
      optedOut: false,
    });

    expect(decision).toEqual({
      kind: "disambiguate",
      tier: "ip",
      players: [ALICE, BOB],
    });
  });

  test("opt-out suppresses Tier 2, Tier 3, and Tier 4 auto-locate", () => {
    const decision = resolveLocateDecision({
      onlinePlayers: [ALICE],
      urlQuery: null,
      remembered: { name: ALICE.name },
      verifiedMinecraftName: ALICE.name,
      ipMatches: [{ uuid: ALICE.uuid, name: ALICE.name }],
      hasCoordinateHash: false,
      optedOut: true,
    });

    expect(decision).toEqual({ kind: "none" });
  });
});

describe("remembered identity storage & locate-me fetch", () => {
  test("reads, writes, clears, and rejects malformed localStorage JSON", () => {
    const backing = new Map<string, string>();
    const storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> = {
      getItem: (key) => backing.get(key) ?? null,
      setItem: (key, value) => {
        backing.set(key, value);
      },
      removeItem: (key) => {
        backing.delete(key);
      },
    };

    saveRememberedIdentity({ uuid: ALICE.uuid, name: ALICE.name }, storage);
    expect(readRememberedIdentity(storage)).toEqual({
      uuid: ALICE.uuid,
      name: ALICE.name,
    });

    backing.set(REMEMBERED_IDENTITY_KEY, "{broken json");
    expect(readRememberedIdentity(storage)).toBeNull();

    backing.set(REMEMBERED_IDENTITY_KEY, JSON.stringify({ nope: 123 }));
    expect(readRememberedIdentity(storage)).toBeNull();

    clearRememberedIdentity(storage);
    expect(backing.has(REMEMBERED_IDENTITY_KEY)).toBe(false);
  });

  test("fetchLocateMe validates payload and fails open to [] on error", async () => {
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          Response.json(
            { matches: [{ uuid: "u-1", name: "Alice" }] },
            { status: 200 },
          ),
        );
      expect(
        await fetchLocateMe("https://stats.ts-mc.net/api/v1/livemap/locate-me"),
      ).toEqual([{ uuid: "u-1", name: "Alice" }]);

      globalThis.fetch = vi
        .fn<typeof fetch>()
        .mockRejectedValueOnce(new Error("network down"));
      expect(
        await fetchLocateMe("https://stats.ts-mc.net/api/v1/livemap/locate-me"),
      ).toEqual([]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
