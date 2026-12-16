import {
  MESSAGE_STATUSES,
  type AdminMessageDetail,
  type AdminMessagesResponse,
  type AdminOverviewResponse,
  type MessageStatus,
} from "@shepherdjerred/mail/shared/contract.ts";
import { parseMessageStatus } from "@shepherdjerred/mail/server/schema.ts";
import {
  assembleMailOverview,
  type ListMessagesFilter,
  type RelayOverviewMetadata,
} from "@shepherdjerred/mail/server/store-queries.ts";
import { MAIL_MS_PER_DAY } from "@shepherdjerred/mail/server/store-types.ts";
import {
  empty,
  join,
  mapPrismaMessageDetail,
  mapPrismaMessageSummary,
  sql,
  toNumber,
  type Db,
  type PrismaMessageFields,
  type Sql,
} from "./sql.ts";

function buildMessageWhere(filter: ListMessagesFilter): Sql {
  const clauses: Sql[] = [];

  if (filter.status === "active") {
    clauses.push(sql`status IN ('queued', 'sending', 'retrying')`);
  } else if (filter.status !== undefined && filter.status !== "all") {
    clauses.push(sql`status = ${filter.status}::message_status`);
  }

  if (filter.clientId !== undefined && filter.clientId.length > 0) {
    clauses.push(sql`client_id = ${filter.clientId}`);
  }

  if (filter.tag !== undefined && filter.tag.length > 0) {
    clauses.push(sql`tag = ${filter.tag}`);
  }

  if (filter.q !== undefined && filter.q.trim().length > 0) {
    const needle = filter.q.trim().toLowerCase();
    clauses.push(
      sql`(STRPOS(LOWER(subject), ${needle}) > 0 OR STRPOS(LOWER(to_header), ${needle}) > 0 OR STRPOS(LOWER(from_header), ${needle}) > 0 OR STRPOS(LOWER(rfc_message_id), ${needle}) > 0 OR STRPOS(LOWER(COALESCE(tag, '')), ${needle}) > 0)`,
    );
  }

  return clauses.length > 0 ? sql`WHERE ${join(clauses, " AND ")}` : empty;
}

export async function queryPostgresStatusCounts(
  db: Db,
): Promise<Record<MessageStatus, number>> {
  const counts: Record<MessageStatus, number> = {
    queued: 0,
    sending: 0,
    retrying: 0,
    sent: 0,
    failed: 0,
  };
  const rows = await db.$queryRaw<
    { readonly status: string; readonly c: bigint }[]
  >`SELECT status::text AS status, COUNT(*) AS c FROM messages GROUP BY status`;
  for (const row of rows) {
    const parsed = parseMessageStatus(row.status);
    if (MESSAGE_STATUSES.includes(parsed)) {
      counts[parsed] = toNumber(row.c);
    }
  }
  return counts;
}

export async function queryPostgresMailOverview(
  db: Db,
  relay: RelayOverviewMetadata,
  configuredClientIds: readonly string[],
  nowIso: string,
): Promise<AdminOverviewResponse> {
  const byStatus = await queryPostgresStatusCounts(db);
  const since24hIso = new Date(
    new Date(nowIso).getTime() - MAIL_MS_PER_DAY,
  ).toISOString();

  const [recentTotals] = await db.$queryRaw<
    { readonly sent24h: bigint; readonly failed24h: bigint }[]
  >`SELECT
      COALESCE(SUM(CASE WHEN status = 'sent' AND COALESCE(sent_at, updated_at) >= ${since24hIso} THEN 1 ELSE 0 END), 0) AS sent24h,
      COALESCE(SUM(CASE WHEN status = 'failed' AND COALESCE(failed_at, updated_at) >= ${since24hIso} THEN 1 ELSE 0 END), 0) AS failed24h
    FROM messages`;

  const clientRows = await db.$queryRaw<
    {
      readonly clientId: string;
      readonly sent24h: bigint;
      readonly failed24h: bigint;
      readonly activeCount: bigint;
      readonly totalCount: bigint;
    }[]
  >`SELECT
      client_id AS "clientId",
      COALESCE(SUM(CASE WHEN status = 'sent' AND COALESCE(sent_at, updated_at) >= ${since24hIso} THEN 1 ELSE 0 END), 0) AS sent24h,
      COALESCE(SUM(CASE WHEN status = 'failed' AND COALESCE(failed_at, updated_at) >= ${since24hIso} THEN 1 ELSE 0 END), 0) AS failed24h,
      COALESCE(SUM(CASE WHEN status IN ('queued', 'sending', 'retrying') THEN 1 ELSE 0 END), 0) AS "activeCount",
      COUNT(*) AS "totalCount"
    FROM messages
    GROUP BY client_id`;

  return assembleMailOverview({
    byStatus,
    sent24h: recentTotals === undefined ? 0 : toNumber(recentTotals.sent24h),
    failed24h:
      recentTotals === undefined ? 0 : toNumber(recentTotals.failed24h),
    clientRows: clientRows.map((row) => ({
      clientId: row.clientId,
      sent24h: toNumber(row.sent24h),
      failed24h: toNumber(row.failed24h),
      activeCount: toNumber(row.activeCount),
      totalCount: toNumber(row.totalCount),
    })),
    configuredClientIds,
    relay,
  });
}

export async function queryPostgresMessageList(
  db: Db,
  filter: ListMessagesFilter,
): Promise<AdminMessagesResponse> {
  const limit = Math.min(200, Math.max(1, filter.limit ?? 50));
  const offset = Math.max(0, filter.offset ?? 0);
  const whereSql = buildMessageWhere(filter);

  const [countRow] = await db.$queryRaw<
    { readonly total: bigint }[]
  >`SELECT COUNT(*) AS total FROM messages ${whereSql}`;

  const rows = await db.$queryRaw<PrismaMessageFields[]>`
    SELECT
      id,
      client_id AS "clientId",
      protocol::text AS protocol,
      idempotency_key AS "idempotencyKey",
      rfc_message_id AS "rfcMessageId",
      mail_from AS "mailFrom",
      rcpt_to_json AS "rcptToJson",
      from_header AS "fromHeader",
      to_header AS "toHeader",
      subject,
      tag,
      plain_body AS "plainBody",
      html_body AS "htmlBody",
      headers_json AS "headersJson",
      size_bytes AS "sizeBytes",
      status::text AS status,
      attempt_count AS "attemptCount",
      next_attempt_at AS "nextAttemptAt",
      created_at AS "createdAt",
      updated_at AS "updatedAt",
      sent_at AS "sentAt",
      failed_at AS "failedAt",
      last_smtp_code AS "lastSmtpCode",
      last_smtp_response AS "lastSmtpResponse",
      last_error AS "lastError"
    FROM messages
    ${whereSql}
    ORDER BY created_at DESC, id DESC
    LIMIT ${limit} OFFSET ${offset}
  `;

  return {
    items: rows.map((row) => mapPrismaMessageSummary(row)),
    total: countRow === undefined ? 0 : toNumber(countRow.total),
  };
}

export async function queryPostgresMessageDetail(
  db: Db,
  id: string,
): Promise<AdminMessageDetail | null> {
  const row = await db.message.findUnique({
    where: { id },
    include: {
      attempts: {
        orderBy: [{ attemptNumber: "asc" }, { id: "asc" }],
      },
    },
  });
  if (row === null) {
    return null;
  }
  return mapPrismaMessageDetail(row, row.attempts);
}
