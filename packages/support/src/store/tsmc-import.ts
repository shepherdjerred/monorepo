import type { Prisma, PrismaClient } from "#prisma/client.ts";
import type { ConsoleIdentity } from "@shepherdjerred/console-server";
import {
  tsmcHistoryReceiver,
  tsmcHistoryScope,
} from "./tsmc-migration-access.ts";
import { signature, SupportStoreError, uniqueCollision } from "./primitives.ts";
import { prepareTsmcCases } from "./tsmc-cases.ts";
import { parseTsmcSnapshot } from "./tsmc-snapshot.ts";

export function inspectTsmcHistory(input: unknown) {
  const snapshot = parseTsmcSnapshot(input);
  return { digest: signature(snapshot), ticketCount: snapshot.tickets.length };
}

async function writeTsmcCase(
  tx: Prisma.TransactionClient,
  prepared: ReturnType<typeof prepareTsmcCases>[number],
  actor: string,
) {
  const row = await tx.supportCase.create({
    data: { ...prepared.case, tsmcHistory: { create: prepared.history } },
    select: { number: true, revision: true, createdAt: true },
  });
  await tx.supportEvent.create({
    data: {
      caseNumber: row.number,
      revision: row.revision,
      type: "created",
      actor: `migration:tsmc:${actor}`,
      createdAt: row.createdAt,
    },
  });
}

/** Import a reviewed server snapshot as history. No deliveries are enqueued. */
export async function importTsmcHistory(input: {
  readonly db: PrismaClient;
  readonly identity: ConsoleIdentity;
  readonly snapshot: unknown;
  readonly expectedDigest: string;
}) {
  const snapshot = parseTsmcSnapshot(input.snapshot);
  const actor = tsmcHistoryReceiver(input.identity, snapshot);
  if (actor === null) {
    throw new SupportStoreError(
      "FORBIDDEN",
      "Credential cannot import this TSMC server",
    );
  }
  const digest = signature(snapshot);
  if (digest !== input.expectedDigest) {
    throw new SupportStoreError(
      "CONFLICT",
      "TSMC source snapshot changed after inspection",
    );
  }
  const prepared = prepareTsmcCases(snapshot);
  const { environment, server } = snapshot;
  const where = { environment_server: { environment, server } };
  try {
    return await input.db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${tsmcHistoryScope(snapshot)}, 0))`;
        const previous = await tx.supportTsmcImportReceipt.findUnique({
          where,
        });
        if (previous !== null) {
          if (previous.digest !== digest) {
            throw new SupportStoreError(
              "CONFLICT",
              "This TSMC server already imported a different snapshot",
            );
          }
          return { digest, ticketCount: previous.ticketCount, replayed: true };
        }
        for (const entry of prepared) await writeTsmcCase(tx, entry, actor);
        const ticketCount = prepared.length;
        await tx.supportTsmcImportReceipt.create({
          data: { environment, server, digest, ticketCount },
        });
        return { digest, ticketCount, replayed: false };
      },
      { timeout: 60_000 },
    );
  } catch (error) {
    if (uniqueCollision(error)) {
      throw new SupportStoreError(
        "CONFLICT",
        "TSMC history overlaps a Support case",
      );
    }
    throw error;
  }
}
