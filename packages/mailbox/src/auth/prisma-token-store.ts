import type { ConsumerToken as PrismaConsumerToken } from "#generated/prisma/client.ts";
import type { ConsumerTokenRecord, ConsumerTokenStore } from "./scopes.ts";

export type ConsumerTokenPrismaClient = {
  readonly consumerToken: {
    readonly findUnique: (args: {
      readonly where: { readonly tokenHash: string };
    }) => Promise<PrismaConsumerToken | null>;
  };
};

/**
 * PostgreSQL-backed `ConsumerTokenStore` implemented with Prisma 7.
 *
 * Looks up consumer tokens by SHA-256 hash and returns `undefined` for missing
 * or revoked tokens.
 */
export class PrismaConsumerTokenStore implements ConsumerTokenStore {
  private readonly prisma: ConsumerTokenPrismaClient;

  constructor(prisma: ConsumerTokenPrismaClient) {
    this.prisma = prisma;
  }

  async findByTokenHash(
    tokenHash: string,
  ): Promise<ConsumerTokenRecord | undefined> {
    const row = await this.prisma.consumerToken.findUnique({
      where: { tokenHash },
    });
    if (row?.revokedAt !== null) {
      return undefined;
    }
    return {
      id: row.id,
      consumerId: row.consumerId,
      tokenHash: row.tokenHash,
      scope: row.scope,
      revokedAt: row.revokedAt,
    };
  }
}
