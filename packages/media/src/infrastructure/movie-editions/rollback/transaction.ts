import { z } from "zod";
import type { Prisma } from "#generated/prisma/client.ts";
import type { MovieManagementInvocation } from "#infrastructure/movie-editions/management/invocation.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";

/** Persist the actual transaction identity, never a guessed timestamp or xmin
 * read from a detached composite value. This reads no provenance model row. */
export async function movieRollbackTransactionId(tx: Prisma.TransactionClient) {
  const rows = await tx.$queryRaw`SELECT txid_current()::text AS id`;
  return z
    .tuple([z.strictObject({ id: z.string().regex(/^[1-9]\d*$/u) })])
    .parse(rows)[0].id;
}

export function movieRollbackPlaybackMetadata(input: {
  paths: readonly string[];
  checkedAt: string;
  invocation: MovieManagementInvocation;
  writerExpiresAtMs: number;
  expiresAtMs: number;
}) {
  return {
    sessions: {
      state: "clear" as const,
      pathsHash: identityHash(input.paths),
      checkedAt: input.checkedAt,
    },
    sdk: {
      observedAt: new Date(
        input.invocation.execution.observed.wall,
      ).toISOString(),
      expiresAt: new Date(input.invocation.execution.expiresAtMs).toISOString(),
    },
    writerExpiresAt: new Date(input.writerExpiresAtMs).toISOString(),
    expiresAt: new Date(input.expiresAtMs).toISOString(),
    completedAt: new Date().toISOString(),
  };
}
