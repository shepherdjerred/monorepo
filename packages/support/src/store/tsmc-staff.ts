import type { Prisma, PrismaClient } from "#prisma/client.ts";
import type { ConsoleIdentity } from "@shepherdjerred/console-server";
import {
  caseId,
  caseNumber,
  type CaseEventType,
} from "@shepherdjerred/ops-model/support/contract.ts";
import {
  tsmcHistoryScope,
  TsmcHistoryScopeSchema,
  type TsmcHistoryScope,
} from "@shepherdjerred/ops-model/support/tsmc.ts";
import { z } from "zod";
import {
  lockScope,
  once,
  recordEvent,
  SupportStoreError,
} from "./primitives.ts";
import {
  tsmcCasePriorities,
  tsmcCaseStates,
  tsmcDisplayText,
} from "./tsmc-cases.ts";
import {
  TsmcStaffEvidenceSchema,
  type TsmcStaffWriteSchema,
} from "./tsmc-snapshot.ts";

const ticketNumber = z.int().positive().max(2_147_483_647);
export const TsmcStaffReadSchema = z.discriminatedUnion("view", [
  TsmcHistoryScopeSchema.extend({ view: z.literal("queue") }).strict(),
  TsmcHistoryScopeSchema.extend({
    view: z.literal("ticket"),
    ticketNumber,
  }).strict(),
]);

const caseSelect = {
  number: true,
  revision: true,
  state: true,
  priority: true,
  owner: true,
  updatedAt: true,
} satisfies Prisma.SupportCaseSelect;
const historySelect = {
  privateEvidence: true,
  supportCase: { select: caseSelect },
} satisfies Prisma.SupportTsmcHistorySelect;
type HistoryView = Prisma.SupportTsmcHistoryGetPayload<{
  select: typeof historySelect;
}>;

function evidence(row: HistoryView) {
  const result = TsmcStaffEvidenceSchema.safeParse(row.privateEvidence);
  if (!result.success) {
    throw new SupportStoreError(
      "CONFLICT",
      "The Minecraft ticket history needs reconciliation",
    );
  }
  return result.data;
}

function ticketView(row: HistoryView, stored = evidence(row)) {
  const { number, revision, state, priority, owner, updatedAt } =
    row.supportCase;
  return {
    ticket: stored.ticket,
    staffStatus: stored.staffStatus ?? stored.ticket.status,
    triage: stored.triages[0] ?? null,
    duplicateNumbers: stored.duplicateLinks.map(
      ({ duplicate_id: duplicateId }) => duplicateId,
    ),
    support: {
      id: caseId(number),
      revision,
      state,
      priority,
      owner,
      updatedMillis: updatedAt.getTime(),
    },
  };
}

export function requireTsmcStaff(
  identity: ConsoleIdentity,
  scope: TsmcHistoryScope,
) {
  if (
    identity.kind !== "machine" ||
    !identity.scopes.includes(tsmcHistoryScope(scope, "staff"))
  ) {
    throw new SupportStoreError(
      "FORBIDDEN",
      "Credential cannot access TSMC staff history",
    );
  }
  return identity.id;
}

function tsmcStaffScope({ environment, server }: TsmcHistoryScope) {
  return {
    environment,
    server,
    supportCase: { product: "tsmc", environment, channel: "minecraft" },
  } satisfies Prisma.SupportTsmcHistoryWhereInput;
}

/** Reads Minecraft staff history with the dedicated credential for one server. */
export async function readTsmcStaff(
  db: PrismaClient,
  identity: ConsoleIdentity,
  input: z.output<typeof TsmcStaffReadSchema>,
) {
  requireTsmcStaff(identity, input);
  const where = tsmcStaffScope(input);
  if (input.view === "queue") {
    const rows = await db.supportTsmcHistory.findMany({
      where,
      select: historySelect,
      orderBy: { legacyNumber: "asc" },
    });
    return {
      view: "queue" as const,
      tickets: rows.map((row) => ticketView(row)),
    };
  }
  const rows = await db.supportTsmcHistory.findMany({
    where: { ...where, legacyNumber: input.ticketNumber },
    take: 2,
    select: {
      ...historySelect,
      supportCase: {
        select: {
          ...caseSelect,
          messages: {
            orderBy: { sequence: "asc" },
            select: {
              sequence: true,
              kind: true,
              author: true,
              body: true,
              createdAt: true,
            },
          },
        },
      },
    },
  });
  const [row, duplicate] = rows;
  if (duplicate !== undefined) {
    throw new SupportStoreError(
      "CONFLICT",
      "Ticket number matches multiple Minecraft cases",
    );
  }
  if (row === undefined) return { view: "ticket" as const, ticket: null };
  const stored = evidence(row);
  const bySequence = new Map(
    stored.comments.map((comment) => [comment.sequence, comment]),
  );
  const messages = row.supportCase.messages
    .filter(({ sequence }) => sequence > 1)
    .map((message) => {
      const legacy = bySequence.get(message.sequence);
      return {
        sequence: message.sequence,
        legacyNumber: legacy?.id ?? null,
        authorId:
          legacy?.author ??
          (message.kind === "inbound" ? stored.ticket.reporter : null),
        author: message.author,
        body: message.body,
        staffOnly: message.kind === "note" || message.kind === "system",
        createdMillis: message.createdAt.getTime(),
      };
    });
  return {
    view: "ticket" as const,
    ticket: { ...ticketView(row, stored), messages },
  };
}

type StaffWrite = z.output<typeof TsmcStaffWriteSchema>;

function eventType(change: StaffWrite["change"]): CaseEventType {
  switch (change.type) {
    case "handling":
      return change.status === "claimed" ? "claimed" : "triaged";
    case "triage":
      return "triaged";
    case "comment":
      return change.staffOnly ? "noted" : "approved";
  }
}

function caseChange(
  change: StaffWrite["change"],
  previousOwner: string | null,
): Prisma.SupportCaseUpdateManyMutationInput {
  switch (change.type) {
    case "handling": {
      const owner =
        change.claimer === undefined ? previousOwner : change.claimer;
      if (
        (owner === null && change.status === "claimed") ||
        (owner !== null && change.status === "open")
      ) {
        throw new SupportStoreError(
          "BAD_REQUEST",
          "The Minecraft ticket status and claimer disagree",
        );
      }
      return {
        ...(change.status === undefined
          ? {}
          : { state: tsmcCaseStates[change.status] }),
        priority: tsmcCasePriorities[change.priority],
        ...(change.claimer === undefined ? {} : { owner }),
      };
    }
    case "triage":
      return { priority: tsmcCasePriorities[change.priority] };
    case "comment":
      return {};
  }
}

type Evidence = z.output<typeof TsmcStaffEvidenceSchema>;

async function replaceTriage(
  tx: Prisma.TransactionClient,
  input: StaffWrite,
  change: Extract<StaffWrite["change"], { type: "triage" }>,
): Promise<Prisma.InputJsonObject> {
  const unique = [...new Set(change.duplicateNumbers)];
  const matches = await tx.supportTsmcHistory.count({
    where: { ...tsmcStaffScope(input), legacyNumber: { in: unique } },
  });
  if (matches !== unique.length) {
    throw new SupportStoreError(
      "BAD_REQUEST",
      "A duplicate does not belong to this Minecraft server",
    );
  }
  return {
    triages: [
      {
        ticket_id: input.ticketNumber,
        priority: change.priority,
        evidence: change.evidence,
        draft_reply: change.draftReply,
        at_ms: change.atMillis,
      },
    ],
    duplicateLinks: unique.map((duplicateId) => ({
      ticket_id: input.ticketNumber,
      duplicate_id: duplicateId,
    })),
  };
}

async function appendComment(
  tx: Prisma.TransactionClient,
  input: StaffWrite,
  stored: Evidence,
  change: Extract<StaffWrite["change"], { type: "comment" }>,
): Promise<Prisma.InputJsonObject> {
  const sequence = input.expectedRevision + 1;
  const previous = stored.comments.reduce(
    (highest, comment) => Math.max(highest, comment.id),
    stored.lastCommentNumber ?? sequence,
  );
  const id = previous + 1;
  if (!ticketNumber.safeParse(id).success) {
    throw new SupportStoreError(
      "CONFLICT",
      "Minecraft comment numbers are exhausted",
    );
  }
  if (change.atMillis < stored.ticket.created_ms) {
    throw new SupportStoreError(
      "BAD_REQUEST",
      "A Minecraft comment cannot predate the ticket",
    );
  }
  await tx.supportMessage.create({
    data: {
      caseNumber: caseNumber(input.id),
      sequence,
      kind: change.staffOnly ? "note" : "reply",
      author: change.author,
      body: tsmcDisplayText(change.authorId, change.body),
      createdAt: new Date(change.atMillis),
    },
  });
  return {
    lastCommentNumber: id,
    comments: [
      ...stored.comments,
      {
        id,
        sequence,
        ticket_id: input.ticketNumber,
        author: change.authorId,
        staff_only: change.staffOnly ? 1 : 0,
        body: change.body,
        at_ms: change.atMillis,
      },
    ],
  };
}

function changeEvidence(
  tx: Prisma.TransactionClient,
  input: StaffWrite,
  stored: Evidence,
) {
  const change = input.change;
  switch (change.type) {
    case "handling":
      return change.status === undefined ? {} : { staffStatus: change.status };
    case "triage":
      return replaceTriage(tx, input, change);
    case "comment":
      return appendComment(tx, input, stored, change);
  }
}

/** Applies a revision-checked staff action to the exact scoped Minecraft case. */
export async function writeTsmcStaff(
  db: PrismaClient,
  identity: ConsoleIdentity,
  input: StaffWrite,
) {
  const actorId = requireTsmcStaff(identity, input);
  const number = caseNumber(input.id);
  const scoped = tsmcStaffScope(input);
  const where = {
    ...scoped,
    supportCase: { ...scoped.supportCase, number },
    legacyNumber: input.ticketNumber,
  };
  const type = eventType(input.change);
  const actor = {
    id: `tsmc:${input.environment}:${input.server}:${actorId}`,
    role: "operator",
  } as const;
  if ((await db.supportTsmcHistory.count({ where })) !== 1) {
    throw new SupportStoreError("NOT_FOUND", "No such Minecraft ticket");
  }
  return once(db, { actor, type, input }, async (tx, actorKey) => {
    await lockScope(tx, tsmcHistoryScope(input));
    const row = await tx.supportTsmcHistory.findFirst({
      where,
      select: {
        privateEvidence: true,
        supportCase: { select: { owner: true } },
      },
    });
    if (row === null)
      throw new SupportStoreError("NOT_FOUND", "No such Minecraft ticket");
    const { count } = await tx.supportCase.updateMany({
      where: { number, revision: input.expectedRevision },
      data: {
        ...caseChange(input.change, row.supportCase.owner),
        revision: { increment: 1 },
      },
    });
    if (count !== 1) {
      throw new SupportStoreError(
        "CONFLICT",
        "The Minecraft ticket changed. Refresh before trying again",
      );
    }
    const original = z.record(z.string(), z.json()).parse(row.privateEvidence);
    const stored = TsmcStaffEvidenceSchema.parse(original);
    const patch = await changeEvidence(tx, input, stored);
    const saved = await tx.supportTsmcHistory.updateMany({
      where,
      data: { privateEvidence: { ...original, ...patch } },
    });
    if (saved.count !== 1)
      throw new Error("Minecraft ticket history changed during the write");
    const revision = input.expectedRevision + 1;
    return recordEvent(tx, { number, revision, type, actor: actorKey });
  });
}
