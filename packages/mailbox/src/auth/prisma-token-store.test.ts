import type { ConsumerToken as PrismaConsumerToken } from "#generated/prisma/client.ts";
import { describe, expect, test } from "vitest";
import {
  PrismaConsumerTokenStore,
  type ConsumerTokenPrismaClient,
} from "./prisma-token-store.ts";
import { hashBearerToken, verifyBearerToken } from "./scopes.ts";

function createFakeTokenPrisma(
  rows: readonly PrismaConsumerToken[],
): ConsumerTokenPrismaClient {
  const byHash = new Map(rows.map((row) => [row.tokenHash, row]));
  return {
    consumerToken: {
      findUnique: ({ where }) =>
        Promise.resolve(byHash.get(where.tokenHash) ?? null),
    },
  };
}

describe("PrismaConsumerTokenStore", () => {
  test("maps active tokens, ignores revoked tokens, and returns undefined when missing", async () => {
    const activeHash = hashBearerToken("finance-prod-secret");
    const moveHash = hashBearerToken("antispam-prod-secret");
    const revokedHash = hashBearerToken("revoked-secret");
    const now = new Date("2026-12-26T00:00:00.000Z");

    const prisma = createFakeTokenPrisma([
      {
        id: "tok-1",
        consumerId: "finance",
        tokenHash: activeHash,
        scope: "read_only",
        revokedAt: null,
        createdAt: now,
      },
      {
        id: "tok-2",
        consumerId: "antispam",
        tokenHash: moveHash,
        scope: "read_move_only",
        revokedAt: null,
        createdAt: now,
      },
      {
        id: "tok-3",
        consumerId: "finance",
        tokenHash: revokedHash,
        scope: "read_only",
        revokedAt: new Date("2026-12-26T12:00:00.000Z"),
        createdAt: now,
      },
    ]);

    const tokenStore = new PrismaConsumerTokenStore(prisma);

    expect(await tokenStore.findByTokenHash(activeHash)).toEqual({
      id: "tok-1",
      consumerId: "finance",
      tokenHash: activeHash,
      scope: "read_only",
      revokedAt: null,
    });
    expect(await tokenStore.findByTokenHash(moveHash)).toEqual({
      id: "tok-2",
      consumerId: "antispam",
      tokenHash: moveHash,
      scope: "read_move_only",
      revokedAt: null,
    });
    expect(await tokenStore.findByTokenHash(revokedHash)).toBeUndefined();
    expect(
      await tokenStore.findByTokenHash(hashBearerToken("unknown-token")),
    ).toBeUndefined();

    expect(
      await verifyBearerToken("Bearer finance-prod-secret", tokenStore),
    ).toEqual({
      consumerId: "finance",
      scope: "read_only",
    });
    expect(
      await verifyBearerToken("Bearer revoked-secret", tokenStore),
    ).toBeNull();
    expect(
      await verifyBearerToken("Bearer unknown-token", tokenStore),
    ).toBeNull();
  });
});
