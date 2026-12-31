import type { Prisma, PrismaClient } from "#prisma/client.ts";
import type { ConsoleIdentity } from "@shepherdjerred/console-server";
import { caseId } from "@shepherdjerred/ops-model/support/contract.ts";
import { z } from "zod";
import {
  tsmcHistoryScope,
  TsmcHistoryScopeSchema,
  type TsmcHistoryScope,
} from "@shepherdjerred/ops-model/support/tsmc.ts";
import {
  lockCase,
  lockScope,
  signature,
  SupportStoreError,
  uniqueCollision,
} from "./primitives.ts";
import { prepareTsmcCases, tsmcLegacySubmissionId } from "./tsmc-cases.ts";
import { parseTsmcSnapshot } from "./tsmc-snapshot.ts";

export function inspectTsmcHistory(input: unknown) {
  const snapshot = parseTsmcSnapshot(input);
  return { digest: signature(snapshot), ticketCount: snapshot.tickets.length };
}

function tsmcHistoryReceiver(
  identity: ConsoleIdentity,
  scope: TsmcHistoryScope,
  operation: "import" | "erase",
): string | null {
  return identity.kind === "machine" &&
    identity.scopes.includes(tsmcHistoryScope(scope, operation))
    ? identity.id
    : null;
}

async function importLinks(
  tx: Prisma.TransactionClient,
  { environment, server }: TsmcHistoryScope,
) {
  const links = await tx.supportTsmcHistory.findMany({
    where: { environment, server },
    orderBy: { legacyNumber: "asc" },
    select: {
      legacyNumber: true,
      legacyCreatedAt: true,
      supportCase: { select: { number: true } },
    },
  });
  return links.map(({ supportCase, legacyNumber, legacyCreatedAt }) => {
    const originalNumber = Number(legacyNumber);
    const createdMillis = legacyCreatedAt.getTime();
    return {
      legacyNumber: originalNumber,
      createdMillis,
      submissionId: tsmcLegacySubmissionId({
        server,
        id: originalNumber,
        created_ms: createdMillis,
      }),
      caseId: caseId(supportCase.number),
    };
  });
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
  const actor = tsmcHistoryReceiver(input.identity, snapshot, "import");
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
  const ticketCount = prepared.length;
  const { environment, server } = snapshot;
  const where = { environment_server: { environment, server } };
  try {
    return await input.db.$transaction(
      async (tx) => {
        await lockScope(tx, tsmcHistoryScope(snapshot));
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
          if (previous.ticketCount !== BigInt(ticketCount)) {
            throw new SupportStoreError(
              "CONFLICT",
              "TSMC import receipt does not match the reviewed ticket count",
            );
          }
          return {
            environment,
            server,
            digest,
            ticketCount,
            replayed: true,
            links: await importLinks(tx, snapshot),
          };
        }
        for (const entry of prepared) await writeTsmcCase(tx, entry, actor);
        await tx.supportTsmcImportReceipt.create({
          data: {
            environment,
            server,
            digest,
            ticketCount: BigInt(ticketCount),
          },
        });
        return {
          environment,
          server,
          digest,
          ticketCount,
          replayed: false,
          links: await importLinks(tx, snapshot),
        };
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

const EraseTsmcHistorySchema = TsmcHistoryScopeSchema.extend({
  playerId: z.uuid().toLowerCase(),
}).strict();
type EraseTsmcHistory = z.output<typeof EraseTsmcHistorySchema>;

async function eraseOwnedCases(
  tx: Prisma.TransactionClient,
  { environment, server, playerId }: EraseTsmcHistory,
): Promise<number> {
  const cases = await tx.supportCase.findMany({
    where: {
      product: "tsmc",
      environment,
      channel: "minecraft",
      requesterId: { equals: `${server}:${playerId}`, mode: "insensitive" },
      OR: [
        { tsmcHistory: { is: { environment, server } } },
        {
          tsmcHistory: { is: null },
          conversationId: { startsWith: `tsmc:${server}:ticket:` },
          context: { path: ["server"], equals: server },
        },
      ],
    },
    select: { number: true },
    orderBy: { number: "asc" },
  });
  const numbers = cases.map(({ number }) => number);
  for (const number of numbers) await lockCase(tx, number);
  const inScope = { caseNumber: { in: numbers } };
  if (
    (await tx.supportDelivery.count({
      where: { ...inScope, state: "sending" },
    })) !== 0
  ) {
    throw new SupportStoreError("CONFLICT", "A TSMC reply is being delivered");
  }
  await tx.supportSourceEvent.updateMany({
    where: inScope,
    data: { signature: null },
  });
  const { count } = await tx.supportCase.deleteMany({
    where: { number: { in: numbers } },
  });
  return count;
}

function eraseAuthoredComments(
  tx: Prisma.TransactionClient,
  { environment, server, playerId }: EraseTsmcHistory,
) {
  // The imported sequence is stable after an earlier comment has been erased.
  return tx.$queryRaw<{ count: number }[]>`
    WITH comments AS (
      SELECT c.number AS case_number, history.conversation_id, item.value, item.position,
        lower(item.value ->> 'author') = ${playerId} AS erased
      FROM support_tsmc_history AS history
      JOIN support_cases AS c USING (product, environment, channel, conversation_id)
      CROSS JOIN LATERAL jsonb_array_elements(history.private_evidence -> 'comments')
        WITH ORDINALITY AS item(value, position)
      WHERE history.environment = ${environment} AND history.server = ${server}
    ), removed AS (
      DELETE FROM support_messages AS message USING comments
      WHERE comments.erased
        AND message.case_number = comments.case_number
        AND message.sequence = (comments.value ->> 'sequence')::integer
    ), retained AS (
      SELECT conversation_id, coalesce(
        jsonb_agg(value ORDER BY position) FILTER (WHERE NOT erased), '[]'::jsonb
      ) AS items
      FROM comments GROUP BY conversation_id HAVING bool_or(erased)
    ), redacted AS (
      UPDATE support_tsmc_history AS history
      SET private_evidence = jsonb_set(history.private_evidence, '{comments}', retained.items)
      FROM retained WHERE history.conversation_id = retained.conversation_id
        AND history.environment = ${environment} AND history.server = ${server}
    )
    SELECT count(*)::integer FROM comments WHERE erased
  `;
}

async function eraseLegacyClaims(
  tx: Prisma.TransactionClient,
  { environment, server, playerId }: EraseTsmcHistory,
) {
  // A newer Support owner may have replaced the original Minecraft claimer.
  const [result] = await tx.$queryRaw<{ count: number }[]>`
    WITH claimed AS (
      SELECT c.number AS case_number, history.conversation_id
      FROM support_tsmc_history AS history
      JOIN support_cases AS c USING (product, environment, channel, conversation_id)
      WHERE history.environment = ${environment} AND history.server = ${server}
        AND lower(history.private_evidence #>> '{ticket,claimer}') = ${playerId}
    ), cleared AS (
      UPDATE support_cases AS c SET owner = NULL
      FROM support_tsmc_history AS history
      WHERE (c.product, c.environment, c.channel, c.conversation_id) =
        (history.product, history.environment, history.channel, history.conversation_id)
        AND history.environment = ${environment} AND history.server = ${server}
        AND lower(c.owner) = ${playerId}
      RETURNING c.number AS case_number
    ), redacted AS (
      UPDATE support_tsmc_history AS history
      SET private_evidence = jsonb_set(history.private_evidence, '{ticket,claimer}', 'null'::jsonb)
      FROM claimed WHERE history.conversation_id = claimed.conversation_id
        AND history.environment = ${environment} AND history.server = ${server}
      RETURNING claimed.case_number
    )
    SELECT count(*)::integer FROM (
      SELECT case_number FROM cleared UNION SELECT case_number FROM redacted
    ) AS affected
  `;
  if (result === undefined)
    throw new Error("Missing TSMC claim erasure result");
  return result.count;
}

function eraseLinkedDecisions(
  tx: Prisma.TransactionClient,
  { environment, server, playerId }: EraseTsmcHistory,
) {
  // Match the structured subject and reviewer roles erased by The Storm.
  // Only rewrite the decision array on rows for which at least one entry matches.
  return tx.$executeRaw`
    WITH decisions AS (
      SELECT
        history.conversation_id,
        item.value,
        item.position,
        ${playerId} IN (
          lower(item.value ->> 'player'),
          coalesce(lower(item.value ->> 'overturned_by'), ''),
          coalesce(lower(item.value ->> 'endorsed_by'), '')
        ) AS erased
      FROM support_tsmc_history AS history
      CROSS JOIN LATERAL jsonb_array_elements(history.private_evidence -> 'agentDecisions')
        WITH ORDINALITY AS item(value, position)
      WHERE history.environment = ${environment} AND history.server = ${server}
    ), retained AS (
      SELECT conversation_id, coalesce(
        jsonb_agg(value ORDER BY position) FILTER (WHERE NOT erased), '[]'::jsonb
      ) AS items
      FROM decisions GROUP BY conversation_id HAVING bool_or(erased)
    )
    UPDATE support_tsmc_history AS history
    SET private_evidence = jsonb_set(history.private_evidence, '{agentDecisions}', retained.items)
    FROM retained WHERE history.conversation_id = retained.conversation_id
      AND history.environment = ${environment} AND history.server = ${server}
  `;
}

/** Reset one verified player's TSMC data within a single server. */
export async function eraseTsmcHistory(input: {
  readonly db: PrismaClient;
  readonly identity: ConsoleIdentity;
  readonly request: unknown;
}) {
  const request = EraseTsmcHistorySchema.safeParse(input.request).data;
  if (request === undefined) {
    throw new SupportStoreError("BAD_REQUEST", "Invalid TSMC erasure request");
  }
  if (tsmcHistoryReceiver(input.identity, request, "erase") === null) {
    throw new SupportStoreError(
      "FORBIDDEN",
      "Credential cannot erase data for this TSMC server",
    );
  }
  return input.db.$transaction(async (tx) => {
    await lockScope(tx, tsmcHistoryScope(request));
    const { environment, server } = request;
    const receipt = await tx.supportTsmcImportReceipt.findUnique({
      where: { environment_server: { environment, server } },
      select: { server: true },
    });
    if (receipt === null) {
      throw new SupportStoreError(
        "CONFLICT",
        "TSMC history import is incomplete",
      );
    }
    const erasedCases = await eraseOwnedCases(tx, request);
    const clearedClaims = await eraseLegacyClaims(tx, request);
    const [comments] = await eraseAuthoredComments(tx, request);
    if (comments === undefined) throw new Error("Missing TSMC erasure result");
    const updatedEvidence = await eraseLinkedDecisions(tx, request);
    return {
      erasedCases,
      clearedClaims,
      erasedComments: comments.count,
      updatedEvidence,
    };
  });
}
