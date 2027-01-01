import type { Prisma, PrismaClient } from "#prisma/client.ts";
import type { ConsoleIdentity } from "@shepherdjerred/console-server";
import { clearedSummaryMatches, maskSummary } from "./moderation-projection.ts";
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
  type DeliveryCheckSchema,
  type DeliveryClaimSchema,
  type DeliveryUpdateSchema,
  type Environment,
  type Inbound,
  type ListSchema,
  type Principal,
  type RequesterHistorySchema,
  type WatchSchema,
} from "@shepherdjerred/ops-model/support/contract.ts";
import type { MediaReceiptLookup } from "@shepherdjerred/ops-model/support/media.ts";
import {
  scoutInbound,
  type ScoutConversationSchema,
  type ScoutEraseSchema,
  type ScoutIntakeSchema,
  type ScoutMarkReadSchema,
  type ScoutRequesterScopeSchema,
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
import { checkDelivery, claimDelivery, updateDelivery } from "./delivery.ts";
import { ingest, requesterGet, requesterList } from "./inbound.ts";
import { mediaReceipt } from "./media-receipts.ts";
import { SupportStoreError } from "./primitives.ts";
import {
  eraseScoutRequester,
  scoutConversation,
  scoutMarkRead,
  scoutUnread,
} from "./scout-history.ts";
import {
  completeScoutDraft,
  findScoutDownload,
  removeScoutDraft,
  reserveScoutDraft,
  scoutDrafts,
} from "./scout-attachments.ts";
import {
  checkScoutAttachmentJob,
  claimScoutAttachmentJob,
  retryScoutArchive,
  settleScoutAttachmentJob,
} from "./scout-attachment-jobs.ts";
import {
  checkScoutNotification,
  claimScoutNotification,
  queueScoutRejection,
  settleScoutNotification,
} from "./scout-notifications.ts";
import { eraseTsmcHistory, importTsmcHistory } from "./tsmc-history.ts";
import {
  ingestTsmcNative,
  type TsmcNativeIntakeSchema,
} from "./tsmc-native-intake.ts";
import {
  readTsmcStaff,
  writeTsmcStaff,
  type TsmcStaffReadSchema,
} from "./tsmc-staff.ts";
import type { TsmcStaffWriteSchema } from "./tsmc-snapshot.ts";
import { trackerFollowupQueue, trackerFollowups } from "./tracker-followups.ts";

async function searchScope(
  db: PrismaClient,
  actor: Principal,
  search: string | undefined,
  moderated: boolean,
): Promise<Prisma.SupportCaseWhereInput> {
  if (search === undefined) return {};
  const ref = CaseIdSchema.safeParse(search.toUpperCase());
  if (ref.success) return { number: caseNumber(ref.data) };
  const term = {
    contains: search.replaceAll(/[\\%_]/gu, String.raw`\$&`),
    mode: "insensitive",
  } as const;
  const metadata = [{ trackerId: term }, { owner: term }];
  if (actor.role === "agent") return { OR: metadata };
  if (moderated) {
    const matching = await clearedSummaryMatches(db, search);
    return { OR: [...metadata, { number: { in: matching } }] };
  }
  return { OR: [...metadata, { title: term }, { requester: term }] };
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
  constructor(
    db: ConstructorParameters<typeof CaseWrites>[0],
    private readonly moderationEnabled: () => Promise<boolean> = () =>
      Promise.resolve(false),
  ) {
    super(db);
  }
  readonly scoutNotifications = {
    claim: (environment: Environment) =>
      claimScoutNotification(this.db, environment),
    check: (input: Parameters<typeof checkScoutNotification>[1]) =>
      checkScoutNotification(this.db, input),
    reject: (input: Parameters<typeof queueScoutRejection>[1]) =>
      queueScoutRejection(this.db, input),
    settle: (input: Parameters<typeof settleScoutNotification>[1]) =>
      settleScoutNotification(this.db, input),
  };

  readonly scoutAttachments = {
    drafts: (input: Parameters<typeof scoutDrafts>[1]) =>
      scoutDrafts(this.db, input),
    reserve: (input: Parameters<typeof reserveScoutDraft>[1]) =>
      reserveScoutDraft(this.db, input),
    complete: (input: Parameters<typeof completeScoutDraft>[1]) =>
      completeScoutDraft(this.db, input),
    download: (input: Parameters<typeof findScoutDownload>[1]) =>
      findScoutDownload(this.db, input),
    remove: (input: Parameters<typeof removeScoutDraft>[1]) =>
      removeScoutDraft(this.db, input),
    retry: (input: Parameters<typeof retryScoutArchive>[1]) =>
      retryScoutArchive(this.db, input),
    claim: (environment: Environment) =>
      claimScoutAttachmentJob(this.db, environment),
    check: (input: Parameters<typeof checkScoutAttachmentJob>[1]) =>
      checkScoutAttachmentJob(this.db, input),
    settle: (input: Parameters<typeof settleScoutAttachmentJob>[1]) =>
      settleScoutAttachmentJob(this.db, input),
  };
  async list(
    actor: Principal,
    input: z.output<typeof ListSchema>,
  ): Promise<CasePage> {
    const moderated =
      actor.role === "operator" && (await this.moderationEnabled());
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
        await searchScope(this.db, actor, input.search, moderated),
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
    const checks = moderated
      ? await this.db.supportModerationCheck.findMany({
          where: {
            supportCase: { number: { in: page.map(({ number }) => number) } },
            sourceKey: { in: ["title", "requester"] },
          },
          include: { supportCase: { select: { number: true } } },
        })
      : [];
    const checksByCase = Map.groupBy(
      checks,
      ({ supportCase }) => supportCase.number,
    );
    return {
      items: page.map((row) =>
        moderated
          ? maskSummary(summarize(row), checksByCase.get(row.number) ?? [])
          : summarize(row),
      ),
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
    return detail(row, await this.moderationEnabled());
  }

  trackerFollowups(input: Parameters<typeof trackerFollowups>[1]) {
    return trackerFollowups(this.db, input);
  }

  trackerFollowupQueue(
    input: Parameters<typeof trackerFollowupQueue>[1],
    reader: Parameters<typeof trackerFollowupQueue>[2],
  ) {
    return trackerFollowupQueue(this.db, input, reader);
  }

  async confirmedTrackerLink(id: string) {
    const row = await this.db.supportCase.findUnique({
      where: { number: caseNumber(id) },
      select: { trackerId: true },
    });
    if (row === null) throw new SupportStoreError("NOT_FOUND", "No such case");
    return row.trackerId;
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
  mediaReceipt(input: MediaReceiptLookup) {
    return mediaReceipt(this.db, input);
  }
  scoutConversation(input: z.output<typeof ScoutConversationSchema>) {
    return scoutConversation(this.db, input);
  }
  scoutMarkRead(input: z.output<typeof ScoutMarkReadSchema>) {
    return scoutMarkRead(this.db, input);
  }
  scoutErase(input: z.output<typeof ScoutEraseSchema>) {
    return eraseScoutRequester(this.db, input);
  }
  scoutUnread(input: z.output<typeof ScoutRequesterScopeSchema>) {
    return scoutUnread(this.db, input);
  }
  async scoutHistoryImported(environment: Environment) {
    return (
      (await this.db.scoutLegacyImport.count({ where: { environment } })) === 1
    );
  }
  scoutIngest(input: z.output<typeof ScoutIntakeSchema>) {
    const { body, details } = scoutInbound(input);
    const attachments =
      input.attachmentIds.length + input.discordAttachments.length === 0
        ? undefined
        : { web: input.attachmentIds, discord: input.discordAttachments };
    return ingest(this.db, body, details, attachments);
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
  tsmcNativeIntake(input: z.output<typeof TsmcNativeIntakeSchema>) {
    return ingestTsmcNative(this.db, input);
  }
  tsmcStaffRead(
    identity: ConsoleIdentity,
    input: z.output<typeof TsmcStaffReadSchema>,
  ) {
    return readTsmcStaff(this.db, identity, input);
  }
  tsmcStaffWrite(
    identity: ConsoleIdentity,
    input: z.output<typeof TsmcStaffWriteSchema>,
  ) {
    return writeTsmcStaff(this.db, identity, input);
  }
  claimDelivery(input: z.output<typeof DeliveryClaimSchema>) {
    return claimDelivery(this.db, input);
  }
  checkDelivery(input: z.output<typeof DeliveryCheckSchema>) {
    return checkDelivery(this.db, input);
  }

  updateDelivery(input: z.output<typeof DeliveryUpdateSchema>) {
    return updateDelivery(this.db, input);
  }
}
