import type { Hono } from "hono";

import {
  BalanceSnapshotInputSchema,
  type BalanceSnapshot,
} from "#modules/llm/schema.ts";

export function registerFixtureBalanceSnapshots(app: Hono): void {
  const snapshots = new Map<string, BalanceSnapshot>();
  app.get("/admin/v1/finance/balance-snapshots", (c) =>
    c.json([...snapshots.values()]),
  );
  app.post("/admin/v1/finance/balance-snapshots", async (c) => {
    const input = BalanceSnapshotInputSchema.parse(await c.req.json());
    const row = {
      ...input,
      id: crypto.randomUUID(),
      estimate_usd: null,
      difference_usd: null,
    };
    const key = JSON.stringify([row.provider, row.account_id]);
    const previous = snapshots.get(key);
    if (previous === undefined || previous.observed_at <= row.observed_at) {
      snapshots.set(key, row);
    }
    return c.json(row, 201);
  });
}
