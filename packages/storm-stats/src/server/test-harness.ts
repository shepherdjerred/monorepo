import type { Hono } from "hono";
import { expect } from "vitest";
import type { PlayerGameplaySnapshot } from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import { seedDemoData } from "@shepherdjerred/storm-stats/seed-demo.ts";
import { createPublicApp, createStaffApp } from "./app.ts";
import { SkinTextureService, type SkinTexturePort } from "./skin-textures.ts";
import { StormStatsStore } from "./store.ts";

export async function requestJson(
  app: Hono,
  pathName: string,
): Promise<unknown> {
  const response = await app.request(pathName);
  expect(response.status).toBe(200);
  return response.json();
}

const NO_UPSTREAM_PORT: SkinTexturePort = {
  fetchTexture: () => Promise.resolve({ kind: "not_found" }),
};

/** A skin service whose upstream is never reached unless a test provides a port. */
export function createTestSkinTextures(
  store: StormStatsStore,
  port?: SkinTexturePort,
): SkinTextureService {
  return new SkinTextureService({
    storage: store,
    port: port ?? NO_UPSTREAM_PORT,
  });
}

export function openSeededTestApps(
  now: Date,
  clientRoot?: string,
): {
  readonly store: StormStatsStore;
  readonly publicApp: Hono;
  readonly staffApp: Hono;
  readonly setPublicEnabled: (enabled: boolean) => void;
  readonly setRedesignEnabled: (enabled: boolean) => void;
} {
  const store = StormStatsStore.open(":memory:");
  seedDemoData(store, now);
  let publicEnabled = true;
  let redesignEnabled = false;
  const publicApp = createPublicApp({
    store,
    skinTextures: createTestSkinTextures(store),
    publicEnabled: () => Promise.resolve(publicEnabled),
    redesignEnabled: () => Promise.resolve(redesignEnabled),
    ...(clientRoot === undefined ? {} : { clientRoot }),
    now: () => now,
  });
  const staffApp = createStaffApp({
    store,
    skinTextures: createTestSkinTextures(store),
    publicEnabled: () => Promise.resolve(publicEnabled),
    redesignEnabled: () => Promise.resolve(redesignEnabled),
    ...(clientRoot === undefined ? {} : { clientRoot }),
    now: () => now,
  });
  return {
    store,
    publicApp,
    staffApp,
    setPublicEnabled: (enabled: boolean) => {
      publicEnabled = enabled;
    },
    setRedesignEnabled: (enabled: boolean) => {
      redesignEnabled = enabled;
    },
  };
}

/** The smallest valid player snapshot: zeroed gameplay, every optional block null. */
export function basePlayerSnapshot(
  playerUuid: string,
  capturedAt: string,
): PlayerGameplaySnapshot {
  return {
    playerUuid,
    playerName: `P${playerUuid.slice(-4)}`,
    capturedAt,
    nickname: null,
    primaryGroup: "default",
    crystals: 0,
    rwfCredits: 0,
    townName: null,
    townKind: null,
    townRole: null,
    townClaims: 0,
    powerLevel: 0,
    topSkill: null,
    topSkillLevel: 0,
    skills: {},
    tracks: null,
    questsCompleted: null,
    arenaBestWaves: {},
    rwfMatches: 0,
    rwfWins: 0,
    rwfLosses: 0,
    rwfKills: 0,
    rwfDeaths: 0,
    progression: null,
    rwfDetail: null,
    arenaDetail: null,
    vanillaStats: null,
    worldExtras: null,
  };
}
