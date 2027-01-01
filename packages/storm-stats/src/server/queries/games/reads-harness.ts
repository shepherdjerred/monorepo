/** A public app over an empty store, for the games reads' tests. */
import { Hono } from "hono";
import { expect } from "vitest";
import type { z } from "zod";
import { registerNextReads } from "@shepherdjerred/storm-stats/server/next/reads.ts";
import { StormStatsStore } from "@shepherdjerred/storm-stats/server/store.ts";

export function gamesHarness(now: string) {
  const store = StormStatsStore.open(":memory:");
  const app = new Hono();
  registerNextReads(app, {
    store,
    now: () => new Date(now),
    viewer: "public",
    enabled: () => Promise.resolve(true),
  });
  async function read<T>(path: string, schema: z.ZodType<T>): Promise<T> {
    const response = await app.request(path);
    expect(response.status).toBe(200);
    return schema.parse(await response.json());
  }
  return { store, app, read };
}
