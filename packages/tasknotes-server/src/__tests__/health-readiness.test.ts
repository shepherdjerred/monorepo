import { describe, expect, test } from "vitest";
import { z } from "zod";
import { createFacetApp } from "../app.ts";
import { createDatabase } from "../infrastructure/database.ts";
import { InMemoryFacetStore } from "../v1/stores/in-memory-store.ts";
import { PrismaFacetStore } from "../v1/stores/prisma-store.ts";

const ReadinessSchema = z.object({
  status: z.string(),
  checks: z.object({ database: z.string() }),
});

// Port 1 refuses connections immediately, so the database is configured but
// unreachable.
const UNREACHABLE_DATABASE_URL = "postgresql://u:p@127.0.0.1:1/tasknotes";

describe("liveness and readiness", () => {
  test("/readyz is not ready and names the database when it is unreachable, while /healthz stays up", async () => {
    const database = createDatabase(UNREACHABLE_DATABASE_URL);
    try {
      const app = createFacetApp({
        store: new PrismaFacetStore(database),
        readyChecks: {
          database: async () => {
            await database.$queryRaw`SELECT 1`;
          },
        },
        getAuthToken: () => "owner-token",
      });

      const ready = await app.request("/readyz");
      expect(ready.status).toBe(503);
      expect(ReadinessSchema.parse(await ready.json())).toEqual({
        status: "unavailable",
        checks: { database: "down" },
      });

      const live = await app.request("/healthz");
      expect(live.status).toBe(200);
    } finally {
      await database.$disconnect();
    }
  });

  test("/readyz is ready when every check passes, without credentials", async () => {
    const app = createFacetApp({
      store: new InMemoryFacetStore(),
      getAuthToken: () => "owner-token",
      readyChecks: { database: () => Promise.resolve() },
    });

    const ready = await app.request("/readyz");
    expect(ready.status).toBe(200);
    expect(ReadinessSchema.parse(await ready.json())).toEqual({
      status: "ok",
      checks: { database: "ok" },
    });
  });
});
