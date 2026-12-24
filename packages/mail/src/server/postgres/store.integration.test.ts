import { describe, expect, test } from "vitest";
import { AdminMessageDetailSchema } from "@shepherdjerred/mail/shared/contract.ts";
import { createMailSender } from "@shepherdjerred/mail/sender";
import { startMailServer } from "@shepherdjerred/mail/server/server.ts";
import {
  buildSampleEnqueueInput,
  registerMailRepositoryContractSuite,
  type HarnessCreator,
} from "@shepherdjerred/mail/server/store-contract.ts";
import { registerMailPagingContractSuite } from "@shepherdjerred/mail/server/store-paging-contract.ts";
import { PostgresMailStore } from "./store.ts";
import { createMigratedMailTestDatabase } from "./test-database.ts";

const createHarness: HarnessCreator = async () => {
  const db = await createMigratedMailTestDatabase();
  return {
    factory: {
      open: async (options) =>
        await PostgresMailStore.connect(db.databaseUrl, options),
      reopenSameBacking: async (options) =>
        await PostgresMailStore.connect(db.databaseUrl, options),
    },
    cleanup: db.drop,
  };
};

registerMailRepositoryContractSuite("PostgresMailStore", createHarness);
registerMailPagingContractSuite("PostgresMailStore", createHarness);

describe("PostgresMailStore PostgreSQL concurrency and server wiring", () => {
  test("FOR UPDATE SKIP LOCKED claims each due message at most once across concurrent workers", async () => {
    const db = await createMigratedMailTestDatabase();
    const storeA = await PostgresMailStore.connect(db.databaseUrl);
    const storeB = await PostgresMailStore.connect(db.databaseUrl);
    try {
      const m1 = await storeA.enqueueMessage(
        buildSampleEnqueueInput({
          subject: "Concurrent 1",
          nowIso: "2026-11-24T12:00:00.000Z",
        }),
      );
      const m2 = await storeA.enqueueMessage(
        buildSampleEnqueueInput({
          subject: "Concurrent 2",
          nowIso: "2026-11-24T12:00:01.000Z",
        }),
      );

      const [c1, c2, c3] = await Promise.all([
        storeA.claimNextDue("2026-11-24T12:00:05.000Z"),
        storeB.claimNextDue("2026-11-24T12:00:05.000Z"),
        storeA.claimNextDue("2026-11-24T12:00:05.000Z"),
      ]);
      const claimedIds = [c1, c2, c3]
        .flatMap((item) => (item === null ? [] : [item.id]))
        .sort();
      expect(claimedIds).toEqual([m1.message.id, m2.message.id].sort());
    } finally {
      await storeA.close();
      await storeB.close();
      await db.drop();
    }
  });

  test("concurrent enqueueMessage calls with the same idempotencyKey converge on one row", async () => {
    const db = await createMigratedMailTestDatabase();
    const store = await PostgresMailStore.connect(db.databaseUrl);
    try {
      const results = await Promise.all(
        Array.from({ length: 5 }, (_, index) =>
          store.enqueueMessage(
            buildSampleEnqueueInput({
              clientId: "alert-dashboard",
              idempotencyKey: "concurrent-idem-1",
              subject: `Attempt ${String(index)}`,
            }),
          ),
        ),
      );
      const uniqueIds = new Set(results.map((r) => r.message.id));
      expect(uniqueIds.size).toBe(1);
      expect(results.filter((r) => !r.deduplicated)).toHaveLength(1);
      expect(results.filter((r) => r.deduplicated)).toHaveLength(4);
    } finally {
      await store.close();
      await db.drop();
    }
  });

  test("startMailServer serves submission, receipt, admin API, and readyz against PostgreSQL", async () => {
    const db = await createMigratedMailTestDatabase();
    const server = await startMailServer({
      env: {
        HOST: "127.0.0.1",
        PORT: "0",
        MAIL_API_PORT: "0",
        DATABASE_URL: db.databaseUrl,
        MAIL_CLIENTS_JSON: JSON.stringify({
          media: {
            token: "pg-test-token-12345",
            allowedFromDomains: ["sjer.red"],
          },
        }),
        FEATURE_FLAGS_MODE: "disabled",
        MAIL_RELAY_ENABLED_FALLBACK: "false",
      },
    });
    try {
      const ready = await fetch(
        `http://127.0.0.1:${String(server.port)}/readyz`,
      );
      expect(ready.status).toBe(200);

      const sender = createMailSender({
        baseUrl: `http://127.0.0.1:${String(server.apiPort)}`,
        token: "pg-test-token-12345",
      });
      const sent = await sender.send({
        to: ["ops@sjer.red"],
        from: "Media <media@sjer.red>",
        subject: "Postgres roundtrip",
        plainBody: "Stored in PostgreSQL via Prisma",
        idempotencyKey: "pg-smoke-1",
      });
      expect(sent.deduplicated).toBe(false);

      const receipt = await sender.receipt(sent.id);
      expect(receipt.id).toBe(sent.id);
      expect(receipt.status).toBe("queued");

      const detailRes = await fetch(
        `http://127.0.0.1:${String(server.port)}/api/admin/messages/${sent.id}`,
      );
      expect(detailRes.status).toBe(200);
      const detail = AdminMessageDetailSchema.parse(await detailRes.json());
      expect(detail.subject).toBe("Postgres roundtrip");
    } finally {
      await server.stop(true);
      await db.drop();
    }
  });
});
