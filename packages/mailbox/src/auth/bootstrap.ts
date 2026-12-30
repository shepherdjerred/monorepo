import type { ConsumerScope as PrismaConsumerScope } from "#generated/prisma/client.ts";
import { hashBearerToken } from "./scopes.ts";

export type ConsumerTokenBootstrapPrismaClient = {
  readonly consumerToken: {
    readonly upsert: (args: {
      readonly where: { readonly tokenHash: string };
      readonly update: { readonly revokedAt: Date | null };
      readonly create: {
        readonly consumerId: string;
        readonly tokenHash: string;
        readonly scope: PrismaConsumerScope;
      };
    }) => Promise<unknown>;
  };
};

/**
 * Ensures the `finance` read-only consumer token from `MAILBOX_FINANCE_TOKEN`
 * exists in PostgreSQL. Idempotent and safe on every boot; never logs the token.
 */
export async function bootstrapFinanceConsumerToken(
  prisma: ConsumerTokenBootstrapPrismaClient,
  rawToken: string | undefined = Bun.env["MAILBOX_FINANCE_TOKEN"],
): Promise<boolean> {
  const trimmed = rawToken?.trim();
  if (trimmed === undefined || trimmed.length === 0) {
    return false;
  }
  const tokenHash = hashBearerToken(trimmed);
  await prisma.consumerToken.upsert({
    where: { tokenHash },
    update: { revokedAt: null },
    create: {
      consumerId: "finance",
      tokenHash,
      scope: "read_only",
    },
  });
  return true;
}
