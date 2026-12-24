import { describe, expect, test, vi } from "vitest";
import type { FlagValue } from "@shepherdjerred/feature-flags/evaluate.ts";
import { createFlagsPrismaClient } from "./readiness/postgres-pool.ts";
import { PostgresFlagsStore } from "./postgres-store.ts";
import { createMigratedTestDatabase } from "./postgres-test-database.ts";
import { FlagValueSchema } from "./schema.ts";
import { startServer } from "./server.ts";
import { registerFlagsStoreContractTests } from "./store-contract.test-support.ts";

registerFlagsStoreContractTests("PostgreSQL", async (options) => {
  const database = await createMigratedTestDatabase();
  try {
    const store = await PostgresFlagsStore.open(database.databaseUrl, options);
    return {
      store,
      cleanup: async () => {
        await store.close();
        await database.drop();
      },
    };
  } catch (error) {
    await database.drop();
    throw error;
  }
});

describe("PostgreSQL store specifics", () => {
  test("caches parsed documents per revision and busts cache on external PostgreSQL revision bumps", async () => {
    const database = await createMigratedTestDatabase();
    const store = await PostgresFlagsStore.open(database.databaseUrl);
    const external = createFlagsPrismaClient(database.databaseUrl);
    try {
      await store.seedFromInventory({ kind: "system", id: "seed" });
      const parseSpy = vi.spyOn(FlagValueSchema, "safeParse");
      expect(await store.revision("scout/prod")).toBe(1);
      expect(await store.revision("missing/prod")).toBeUndefined();
      expect(parseSpy).not.toHaveBeenCalled();

      const first = await store.document("scout/prod");
      expect(first).toBeDefined();
      const initialParses = parseSpy.mock.calls.length;
      expect(initialParses).toBe(first?.flags.length);

      // Cached hit does not re-parse.
      expect(await store.document("scout/prod")).toBe(first);
      expect(await store.evaluate("scout/prod", "dares_enabled", {})).toEqual({
        kind: "value",
        value: false,
      });
      expect(parseSpy).toHaveBeenCalledTimes(initialParses);

      const existing = await store.flag("scout/prod", "dares_enabled");
      if (existing?.flag.type !== "boolean") {
        throw new Error("dares_enabled missing");
      }
      const flipped: FlagValue = { ...existing.flag, default: true };
      await external.flag.update({
        where: {
          deploymentId_key: {
            deploymentId: "scout/prod",
            key: "dares_enabled",
          },
        },
        data: { body: JSON.stringify(flipped) },
      });
      await external.deployment.update({
        where: { id: "scout/prod" },
        data: { revision: { increment: 1 } },
      });

      expect(await store.revision("scout/prod")).toBe(2);
      expect(await store.evaluate("scout/prod", "dares_enabled", {})).toEqual({
        kind: "value",
        value: true,
      });
    } finally {
      vi.restoreAllMocks();
      await external.$disconnect();
      await store.close();
      await database.drop();
    }
  });

  test("startServer selects PostgreSQL from DATABASE_URL and FLAGS_DATABASE_URL", async () => {
    const database = await createMigratedTestDatabase();
    const keys = [
      "DATABASE_URL",
      "FLAGS_DATABASE_URL",
      "FLAGS_DATABASE_PATH",
      "FLAGS_EVALUATION_PORT",
      "FLAGS_TRUSTED_PROXIES",
      "FLAGS_INGRESS_IDENTITY_DIR",
    ] as const;
    const saved = new Map(keys.map((key) => [key, Bun.env[key]]));
    try {
      for (const key of keys) Reflect.deleteProperty(Bun.env, key);
      Bun.env["DATABASE_URL"] = database.databaseUrl;
      Bun.env["FLAGS_EVALUATION_PORT"] = "0";
      Bun.env["FLAGS_TRUSTED_PROXIES"] = "127.0.0.1";

      const started = await startServer(0, "127.0.0.1", {
        handleSignals: false,
      });
      try {
        const snapshot = await fetch(
          `http://127.0.0.1:${String(started.evaluationPort)}/v1/deployments/scout/prod/snapshot`,
        );
        expect(snapshot.status).toBe(200);
        expect(snapshot.headers.get("etag")).toBe('"1"');
      } finally {
        await started.stop();
      }

      // Restarting with FLAGS_DATABASE_URL reads the persisted PostgreSQL data.
      Reflect.deleteProperty(Bun.env, "DATABASE_URL");
      Bun.env["FLAGS_DATABASE_URL"] = database.databaseUrl;
      const restarted = await startServer(0, "127.0.0.1", {
        handleSignals: false,
      });
      try {
        const evaluate = await fetch(
          `http://127.0.0.1:${String(restarted.evaluationPort)}/v1/evaluate`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              deployment: "scout/prod",
              key: "dares_enabled",
            }),
          },
        );
        expect(evaluate.status).toBe(200);
        expect(await evaluate.json()).toEqual({ enabled: false });
      } finally {
        await restarted.stop();
      }
    } finally {
      for (const [key, value] of saved) {
        if (value === undefined) Reflect.deleteProperty(Bun.env, key);
        else Bun.env[key] = value;
      }
      await database.drop();
    }
  });
});
