import type { Hono } from "hono";
import { expect } from "vitest";
import { seedDemoData } from "@shepherdjerred/storm-stats/seed-demo.ts";
import { createPublicApp, createStaffApp } from "./app.ts";
import { StormStatsStore } from "./store.ts";

export async function requestJson(
  app: Hono,
  pathName: string,
): Promise<unknown> {
  const response = await app.request(pathName);
  expect(response.status).toBe(200);
  return response.json();
}

export function openSeededTestApps(now: Date): {
  readonly store: StormStatsStore;
  readonly publicApp: Hono;
  readonly staffApp: Hono;
  readonly setPublicEnabled: (enabled: boolean) => void;
} {
  const store = StormStatsStore.open(":memory:");
  seedDemoData(store, now);
  let publicEnabled = true;
  const publicApp = createPublicApp({
    store,
    publicEnabled: () => Promise.resolve(publicEnabled),
    now: () => now,
  });
  const staffApp = createStaffApp({
    store,
    publicEnabled: () => Promise.resolve(publicEnabled),
    now: () => now,
  });
  return {
    store,
    publicApp,
    staffApp,
    setPublicEnabled: (enabled: boolean) => {
      publicEnabled = enabled;
    },
  };
}
