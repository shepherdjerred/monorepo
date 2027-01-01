import type { Hono } from "hono";
import { systemClock } from "#shared/time";

import {
  BalanceSnapshotInputSchema,
  type BalanceSnapshot,
} from "#modules/llm/schema.ts";

export function registerFixtureBalanceSnapshots(app: Hono): void {
  const snapshots = new Map<string, BalanceSnapshot>();
  app.get("/admin/v1/finance/runway", (c) => {
    const now = systemClock.now();
    return c.json(
      ["openai", "anthropic"].map((provider) => {
        const openai = provider === "openai";
        const row = snapshots.get(JSON.stringify([provider, "organization"]));
        const balance = row?.included_usd ?? (openai ? 30 : 80);
        return {
          provider,
          observed_at:
            row?.observed_at ?? now.subtract({ hours: 5 }).toString(),
          expires_at: row?.expires_at ?? now.add({ hours: 240 }).toString(),
          grant_usd: row?.grant_usd ?? 100,
          included_usd: balance,
          purchased_usd: row?.purchased_usd ?? 25,
          estimated_remaining_usd: balance,
          daily_allowance_usd: balance / 10,
          daily_spend_usd: 5,
          depletion_at: openai ? now.add({ hours: 144 }).toString() : null,
          projected_purchased_usd: openai ? 20 : 0,
          purchased_used_usd: 0,
          stale: false,
          needs_observation: false,
          at_risk: openai,
          complimentary: openai
            ? {
                flagship_tokens: 490_000,
                mini_tokens: 8_950_000,
                unclassified_tokens: 0,
                flagship_limit: 1_000_000,
                mini_limit: 10_000_000,
                reported_at: now.toString(),
                savings_usd: 6.74,
              }
            : null,
        };
      }),
    );
  });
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
