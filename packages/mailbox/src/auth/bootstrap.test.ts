import { describe, expect, test } from "vitest";
import {
  bootstrapAntispamConsumerToken,
  bootstrapFinanceConsumerToken,
  type ConsumerTokenBootstrapPrismaClient,
} from "./bootstrap.ts";
import { hashBearerToken } from "./scopes.ts";

type StoredToken = {
  readonly consumerId: string;
  readonly tokenHash: string;
  readonly scope: "read_only" | "read_move_only";
  readonly revokedAt: Date | null;
};

function createFakeBootstrapPrisma() {
  const byHash = new Map<string, StoredToken>();
  const prisma: ConsumerTokenBootstrapPrismaClient = {
    consumerToken: {
      upsert: ({ where, update, create }) => {
        const existing = byHash.get(where.tokenHash);
        if (existing === undefined) {
          byHash.set(where.tokenHash, {
            consumerId: create.consumerId,
            tokenHash: create.tokenHash,
            scope: create.scope,
            revokedAt: null,
          });
        } else {
          byHash.set(where.tokenHash, {
            ...existing,
            revokedAt: update.revokedAt,
          });
        }
        return Promise.resolve(byHash.get(where.tokenHash));
      },
    },
  };
  return { prisma, byHash };
}

describe("bootstrapFinanceConsumerToken", () => {
  test("skips when token is undefined or blank", async () => {
    const { prisma, byHash } = createFakeBootstrapPrisma();
    expect(await bootstrapFinanceConsumerToken(prisma, undefined)).toBe(false);
    expect(await bootstrapFinanceConsumerToken(prisma, "   ")).toBe(false);
    expect(byHash.size).toBe(0);
  });

  test("idempotently upserts a read_only finance token by SHA-256 hash", async () => {
    const { prisma, byHash } = createFakeBootstrapPrisma();
    const raw = "mailbox-finance-live-secret";
    const expectedHash = hashBearerToken(raw);

    expect(await bootstrapFinanceConsumerToken(prisma, ` ${raw} `)).toBe(true);
    expect(byHash.get(expectedHash)).toEqual({
      consumerId: "finance",
      tokenHash: expectedHash,
      scope: "read_only",
      revokedAt: null,
    });

    // Second call is idempotent and clears revokedAt if previously revoked.
    byHash.set(expectedHash, {
      consumerId: "finance",
      tokenHash: expectedHash,
      scope: "read_only",
      revokedAt: new Date("2026-12-30T00:00:00.000Z"),
    });
    expect(await bootstrapFinanceConsumerToken(prisma, raw)).toBe(true);
    expect(byHash.size).toBe(1);
    expect(byHash.get(expectedHash)?.revokedAt).toBeNull();
  });
});

describe("bootstrapAntispamConsumerToken", () => {
  test("skips when token is undefined or blank", async () => {
    const { prisma, byHash } = createFakeBootstrapPrisma();
    expect(await bootstrapAntispamConsumerToken(prisma, undefined)).toBe(false);
    expect(await bootstrapAntispamConsumerToken(prisma, "   ")).toBe(false);
    expect(byHash.size).toBe(0);
  });

  test("idempotently upserts a read_move_only antispam token by SHA-256 hash", async () => {
    const { prisma, byHash } = createFakeBootstrapPrisma();
    const raw = "mailbox-antispam-live-secret";
    const expectedHash = hashBearerToken(raw);

    expect(await bootstrapAntispamConsumerToken(prisma, ` ${raw} `)).toBe(true);
    expect(byHash.get(expectedHash)).toEqual({
      consumerId: "antispam",
      tokenHash: expectedHash,
      scope: "read_move_only",
      revokedAt: null,
    });
  });
});
