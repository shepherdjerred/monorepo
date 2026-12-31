import type { Prisma } from "#prisma/client.ts";
import type { ConsoleIdentity } from "@shepherdjerred/console-server";
import {
  CaseEventTypeSchema,
  caseId,
  CaseIdSchema,
  caseNumber,
  type AdapterCaseSchema,
  type CaseCounts,
  type CaseDetail,
  type CaseEvents,
  type CasePage,
  type DeliveryClaimSchema,
  type DeliveryUpdateSchema,
  type Inbound,
  type ListSchema,
  type Principal,
  type RequesterHistorySchema,
  type WatchSchema,
} from "@shepherdjerred/ops-model/support/contract.ts";
import {
  scoutInbound,
  type ScoutConversationSchema,
  type ScoutIntakeSchema,
  type ScoutMarkReadSchema,
} from "@shepherdjerred/ops-model/support/scout.ts";
import type { z } from "zod";
import {
  agentSummarySelect,
  caseScope,
  caseSummarySelect,
  detail,
  operatorDetail,
  summarize,
} from "./case-records.ts";
import { CaseWrites } from "./case-writes.ts";
import { claimDelivery, updateDelivery } from "./delivery.ts";
import { ingest, requesterGet, requesterList } from "./inbound.ts";
import { SupportStoreError } from "./primitives.ts";
import { scoutConversation, scoutMarkRead } from "./scout-history.ts";
import { eraseTsmcHistory, importTsmcHistory } from "./tsmc-history.ts";

function searchScope(
  actor: Principal,
  search: string | undefined,
): Prisma.SupportCaseWhereInput {
  if (search === undefined) return {};
  const ref = CaseIdSchema.safeParse(search.toUpperCase());
  if (ref.success) return { number: caseNumber(ref.data) };
  const term = {
    contains: search.replaceAll(/[\\%_]/gu, String.raw`\$&`),
    mode: "insensitive",
  } as const;
  return actor.role === "operator"
    ? {
        OR: [
          { trackerId: term },
          { title: term },
          { requester: term },
          { owner: term },
        ],
      }
    : { OR: [{ trackerId: term }, { owner: term }] };
}

function queueScope(
  filter: z.output<typeof ListSchema>["filter"],
  now: Date,
): Prisma.SupportCaseWhereInput {
  switch (filter) {
    case undefined:
      return {};
    case "drafts":
      return { state: { not: "resolved" }, draft: { isNot: null } };
    case "overdue":
      return { state: { not: "resolved" }, dueAt: { lt: now } };
    case "delivery-problems":
      return { state: { not: "resolved" }, deliveryProblem: true };
  }
}

export class SupportStore extends CaseWrites {
  async list(
    actor: Principal,
    input: z.output<typeof ListSchema>,
  ): Promise<CasePage> {
    const where = {
      AND: [
        caseScope(actor),
        {
          ...(input.product === undefined ? {} : { product: input.product }),
          ...(input.environment === undefined
            ? {}
            : { environment: input.environment }),
          ...(input.state === undefined ? {} : { state: input.state }),
          ...(input.cursor === undefined
            ? {}
            : { number: { lt: caseNumber(input.cursor) } }),
        },
        searchScope(actor, input.search),
        queueScope(input.filter, new Date()),
      ],
    } satisfies Prisma.SupportCaseWhereInput;
    const rows = await this.db.supportCase.findMany({
      where,
      orderBy: { number: "desc" },
      take: input.limit + 1,
      select: actor.role === "agent" ? agentSummarySelect : caseSummarySelect,
    });
    const page = rows.slice(0, input.limit);
    const last = page.at(-1);
    return {
      items: page.map((row) => summarize(row)),
      nextCursor:
        last !== undefined && rows.length > input.limit
          ? caseId(last.number)
          : null,
    };
  }

  async get(actor: Principal, { id }: { id: string }): Promise<CaseDetail> {
    const where = { ...caseScope(actor), number: caseNumber(id) };
    if (actor.role === "agent") {
      const row = await this.db.supportCase.findFirst({
        where,
        select: agentSummarySelect,
      });
      if (row === null)
        throw new SupportStoreError("NOT_FOUND", "No such case");
      return {
        ...summarize(row),
        messages: [],
        draft: null,
        context: {},
        destination: null,
      };
    }
    const row = await this.db.supportCase.findFirst({
      where,
      include: operatorDetail,
    });
    if (row === null) throw new SupportStoreError("NOT_FOUND", "No such case");
    return detail(row);
  }

  async counts(actor: Principal): Promise<CaseCounts> {
    const scope = caseScope(actor);
    const now = new Date();
    const [needsReply, draftsToReview, overdue, deliveryProblems] =
      await this.db.$transaction(
        [
          this.db.supportCase.count({
            where: { ...scope, state: "needs-reply" },
          }),
          this.db.supportCase.count({
            where: { AND: [scope, queueScope("drafts", now)] },
          }),
          this.db.supportCase.count({
            where: { AND: [scope, queueScope("overdue", now)] },
          }),
          this.db.supportCase.count({
            where: { AND: [scope, queueScope("delivery-problems", now)] },
          }),
        ],
        { isolationLevel: "RepeatableRead" },
      );
    return {
      needsReply,
      draftsToReview,
      overdue,
      deliveryProblems,
      updatedAt: now.toISOString(),
    };
  }

  async watch(
    actor: Principal,
    input: z.output<typeof WatchSchema>,
  ): Promise<CaseEvents> {
    const scope = { ...caseScope(actor), number: caseNumber(input.id) };
    const cursor = input.cursor ?? 0;
    const row = await this.db.supportCase.findFirst({
      where: scope,
      select: {
        events: {
          where: { cursor: { gt: cursor } },
          take: 100,
          orderBy: { cursor: "asc" },
          select: { cursor: true, revision: true, type: true, createdAt: true },
        },
      },
    });
    if (row === null) throw new SupportStoreError("NOT_FOUND", "No such case");
    const items = row.events.map((event) => ({
      ...event,
      type: CaseEventTypeSchema.parse(event.type),
      createdAt: event.createdAt.toISOString(),
    }));
    return { items, nextCursor: items.at(-1)?.cursor ?? cursor };
  }

  ingest(input: Inbound) {
    return ingest(this.db, input);
  }
  requesterList(input: z.output<typeof RequesterHistorySchema>) {
    return requesterList(this.db, input);
  }
  requesterGet(input: z.output<typeof AdapterCaseSchema>) {
    return requesterGet(this.db, input);
  }
  scoutConversation(input: z.output<typeof ScoutConversationSchema>) {
    return scoutConversation(this.db, input);
  }
  scoutMarkRead(input: z.output<typeof ScoutMarkReadSchema>) {
    return scoutMarkRead(this.db, input);
  }
  scoutIngest(input: z.output<typeof ScoutIntakeSchema>) {
    if (input.attachmentIds.length > 0 || input.discordAttachments.length > 0) {
      throw new SupportStoreError(
        "BAD_REQUEST",
        "Send Scout screenshots through the current Scout inbox",
      );
    }
    const { body, details } = scoutInbound(input);
    return ingest(this.db, body, details);
  }
  importTsmcHistory(
    identity: ConsoleIdentity,
    snapshot: unknown,
    expectedDigest: string,
  ) {
    return importTsmcHistory({
      db: this.db,
      identity,
      snapshot,
      expectedDigest,
    });
  }
  eraseTsmcHistory(identity: ConsoleIdentity, request: unknown) {
    return eraseTsmcHistory({ db: this.db, identity, request });
  }
  claimDelivery(input: z.output<typeof DeliveryClaimSchema>) {
    return claimDelivery(this.db, input);
  }
  updateDelivery(input: z.output<typeof DeliveryUpdateSchema>) {
    return updateDelivery(this.db, input);
  }
}
