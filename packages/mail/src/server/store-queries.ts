import type { Database, SQLQueryBindings } from "bun:sqlite";
import {
  MESSAGE_STATUSES,
  type AdminClientStats,
  type AdminMessageDetail,
  type AdminMessagesResponse,
  type AdminOverviewResponse,
  type AdminRetentionResponse,
  type MessageStatus,
} from "@shepherdjerred/mail/shared/contract.ts";
import {
  mapMessageDetail,
  mapMessageSummary,
  parseMessageStatus,
  type DeliveryAttemptRow,
  type MessageRow,
} from "./schema.ts";
import {
  buildRetentionDeleteResult,
  buildRetentionDryRunResult,
  formatCancelError,
  isRetentionEligibleRow,
  normalizeRetentionOptions,
  type CancelMessageOptions,
  type CancelMessageResult,
  type ListMessagesFilter,
  type RelayOverviewMetadata,
  type RetentionRunOptions,
  type RetryMessageResult,
} from "./store-types.ts";

const MS_PER_DAY = 86_400_000;

function buildWhereClause(filter: ListMessagesFilter): {
  readonly whereSql: string;
  readonly params: SQLQueryBindings[];
} {
  const clauses: string[] = [];
  const params: SQLQueryBindings[] = [];

  if (filter.status === "active") {
    clauses.push("status IN ('queued', 'sending', 'retrying')");
  } else if (filter.status !== undefined && filter.status !== "all") {
    clauses.push("status = ?");
    params.push(filter.status);
  }

  if (filter.clientId !== undefined && filter.clientId.length > 0) {
    clauses.push("client_id = ?");
    params.push(filter.clientId);
  }

  if (filter.tag !== undefined && filter.tag.length > 0) {
    clauses.push("tag = ?");
    params.push(filter.tag);
  }

  if (filter.q !== undefined && filter.q.trim().length > 0) {
    const needle = filter.q.trim().toLowerCase();
    clauses.push(
      "(INSTR(LOWER(subject), ?) > 0 OR INSTR(LOWER(to_header), ?) > 0 OR INSTR(LOWER(from_header), ?) > 0 OR INSTR(LOWER(rfc_message_id), ?) > 0 OR INSTR(LOWER(COALESCE(tag, '')), ?) > 0)",
    );
    params.push(needle, needle, needle, needle, needle);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  return { whereSql, params };
}

export function queryStatusCounts(db: Database): Record<MessageStatus, number> {
  const counts: Record<MessageStatus, number> = {
    queued: 0,
    sending: 0,
    retrying: 0,
    sent: 0,
    failed: 0,
  };
  const rows = db
    .query<{ status: string; c: number }, []>(
      "SELECT status, COUNT(*) AS c FROM messages GROUP BY status",
    )
    .all();
  for (const row of rows) {
    const parsed = parseMessageStatus(row.status);
    if (MESSAGE_STATUSES.includes(parsed)) {
      counts[parsed] = row.c;
    }
  }
  return counts;
}

export function assembleMailOverview(input: {
  readonly byStatus: Record<MessageStatus, number>;
  readonly sent24h: number;
  readonly failed24h: number;
  readonly clientRows: readonly AdminClientStats[];
  readonly configuredClientIds: readonly string[];
  readonly relay: RelayOverviewMetadata;
}): AdminOverviewResponse {
  const clientStatsMap = new Map<string, AdminClientStats>();
  for (const configuredId of input.configuredClientIds) {
    clientStatsMap.set(configuredId, {
      clientId: configuredId,
      sent24h: 0,
      failed24h: 0,
      activeCount: 0,
      totalCount: 0,
    });
  }
  for (const row of input.clientRows) {
    clientStatsMap.set(row.clientId, row);
  }
  const clients = [...clientStatsMap.values()].sort((a, b) =>
    b.totalCount === a.totalCount
      ? a.clientId.localeCompare(b.clientId)
      : b.totalCount - a.totalCount,
  );
  const { byStatus } = input;
  const active = byStatus.queued + byStatus.sending + byStatus.retrying;
  const all = active + byStatus.sent + byStatus.failed;
  return {
    counts: {
      all,
      queued: byStatus.queued,
      sending: byStatus.sending,
      retrying: byStatus.retrying,
      active,
      sent: byStatus.sent,
      failed: byStatus.failed,
      sent24h: input.sent24h,
      failed24h: input.failed24h,
    },
    relay: input.relay,
    clients,
  };
}

export function queryMailOverview(
  db: Database,
  relay: RelayOverviewMetadata,
  configuredClientIds: readonly string[],
  nowIso: string,
): AdminOverviewResponse {
  const byStatus = queryStatusCounts(db);
  const since24hIso = new Date(
    new Date(nowIso).getTime() - MS_PER_DAY,
  ).toISOString();

  const recentTotals = db
    .query<{ sent24h: number; failed24h: number }, [string, string]>(
      `SELECT
         COALESCE(SUM(CASE WHEN status = 'sent' AND COALESCE(sent_at, updated_at) >= ? THEN 1 ELSE 0 END), 0) AS sent24h,
         COALESCE(SUM(CASE WHEN status = 'failed' AND COALESCE(failed_at, updated_at) >= ? THEN 1 ELSE 0 END), 0) AS failed24h
       FROM messages`,
    )
    .get(since24hIso, since24hIso);

  const clientRows = db
    .query<
      {
        client_id: string;
        sent24h: number;
        failed24h: number;
        active_count: number;
        total_count: number;
      },
      [string, string]
    >(
      `SELECT
         client_id,
         COALESCE(SUM(CASE WHEN status = 'sent' AND COALESCE(sent_at, updated_at) >= ? THEN 1 ELSE 0 END), 0) AS sent24h,
         COALESCE(SUM(CASE WHEN status = 'failed' AND COALESCE(failed_at, updated_at) >= ? THEN 1 ELSE 0 END), 0) AS failed24h,
         COALESCE(SUM(CASE WHEN status IN ('queued', 'sending', 'retrying') THEN 1 ELSE 0 END), 0) AS active_count,
         COUNT(*) AS total_count
       FROM messages
       GROUP BY client_id`,
    )
    .all(since24hIso, since24hIso);

  return assembleMailOverview({
    byStatus,
    sent24h: recentTotals?.sent24h ?? 0,
    failed24h: recentTotals?.failed24h ?? 0,
    clientRows: clientRows.map((row) => ({
      clientId: row.client_id,
      sent24h: row.sent24h,
      failed24h: row.failed24h,
      activeCount: row.active_count,
      totalCount: row.total_count,
    })),
    configuredClientIds,
    relay,
  });
}

export function queryMessageList(
  db: Database,
  filter: ListMessagesFilter,
): AdminMessagesResponse {
  const limit = Math.min(200, Math.max(1, filter.limit ?? 50));
  const offset = Math.max(0, filter.offset ?? 0);
  const { whereSql, params } = buildWhereClause(filter);

  const countRow = db
    .query<{ total: number }, SQLQueryBindings[]>(
      `SELECT COUNT(*) AS total FROM messages ${whereSql}`,
    )
    .get(...params);

  const rows = db
    .query<MessageRow, SQLQueryBindings[]>(
      `SELECT * FROM messages ${whereSql} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
    )
    .all(...params, limit, offset);

  return {
    items: rows.map((row) => mapMessageSummary(row)),
    total: countRow?.total ?? 0,
  };
}

export function queryMessageDetail(
  db: Database,
  id: string,
): AdminMessageDetail | null {
  const row = db
    .query<MessageRow, [string]>("SELECT * FROM messages WHERE id = ?")
    .get(id);
  if (row === null) {
    return null;
  }
  const attempts = db
    .query<DeliveryAttemptRow, [string]>(
      "SELECT * FROM delivery_attempts WHERE message_id = ? ORDER BY attempt_number ASC, id ASC",
    )
    .all(id);
  return mapMessageDetail(row, attempts);
}

export function retrySqliteMessage(
  db: Database,
  id: string,
  nowIso: string,
): RetryMessageResult {
  return db.transaction((): RetryMessageResult => {
    const existing = db
      .query<MessageRow, [string]>("SELECT * FROM messages WHERE id = ?")
      .get(id);
    if (existing === null) {
      return { kind: "not_found" };
    }
    const status = parseMessageStatus(existing.status);
    if (status !== "failed" && status !== "retrying") {
      return { kind: "invalid_status", status };
    }
    db.run(
      `UPDATE messages
       SET status = 'queued', next_attempt_at = ?, claimed_at = NULL,
           failed_at = NULL, updated_at = ?
       WHERE id = ?`,
      [nowIso, nowIso, id],
    );
    const detail = queryMessageDetail(db, id);
    return detail === null
      ? { kind: "not_found" }
      : { kind: "ok", message: detail };
  })();
}

export function cancelSqliteMessage(
  db: Database,
  id: string,
  options?: CancelMessageOptions,
): CancelMessageResult {
  const nowIso = options?.nowIso ?? new Date().toISOString();
  const errorText = formatCancelError(options?.reason);
  return db.transaction((): CancelMessageResult => {
    const result = db.run(
      `UPDATE messages
       SET status = 'failed', claimed_at = NULL, failed_at = ?,
           last_error = ?, updated_at = ?
       WHERE id = ? AND status IN ('queued', 'retrying')`,
      [nowIso, errorText, nowIso, id],
    );
    if (result.changes === 0) {
      const existing = db
        .query<MessageRow, [string]>("SELECT * FROM messages WHERE id = ?")
        .get(id);
      if (existing === null) {
        return { kind: "not_found" };
      }
      return {
        kind: "invalid_status",
        status: parseMessageStatus(existing.status),
      };
    }
    const detail = queryMessageDetail(db, id);
    return detail === null
      ? { kind: "not_found" }
      : { kind: "ok", message: detail };
  })();
}

export function runSqliteRetention(
  db: Database,
  options: RetentionRunOptions,
): AdminRetentionResponse {
  const plan = normalizeRetentionOptions(options);
  if (plan.kind === "noop") {
    return plan.result;
  }
  const { dryRun, cutoffIso, batchSize, excludeIds, excludeSet } = plan;
  const exclusionSql =
    excludeIds.length > 0
      ? ` AND id NOT IN (${excludeIds.map(() => "?").join(", ")})`
      : "";
  const whereSql = `status IN ('sent', 'failed') AND created_at < ? AND updated_at < ?${exclusionSql}`;
  const whereParams: string[] = [cutoffIso, cutoffIso, ...excludeIds];

  if (dryRun) {
    const rows = db
      .query<{ readonly id: string }, [...string[], number]>(
        `SELECT id FROM messages WHERE ${whereSql} ORDER BY created_at ASC, id ASC LIMIT ?`,
      )
      .all(...whereParams, batchSize + 1);
    return buildRetentionDryRunResult(plan, rows);
  }

  return db.transaction((): AdminRetentionResponse => {
    const candidates = db
      .query<
        {
          readonly id: string;
          readonly status: string;
          readonly createdAt: string;
          readonly updatedAt: string;
        },
        [...string[], number]
      >(
        `SELECT id, status, created_at AS createdAt, updated_at AS updatedAt
         FROM messages
         WHERE ${whereSql}
         ORDER BY created_at ASC, id ASC
         LIMIT ?`,
      )
      .all(...whereParams, batchSize);

    const verifiedIds = candidates
      .filter((row) => isRetentionEligibleRow(row, cutoffIso, excludeSet))
      .map((row) => row.id);

    const deletedRows =
      verifiedIds.length === 0
        ? []
        : db
            .query<{ readonly id: string }, string[]>(
              `DELETE FROM messages
               WHERE id IN (${verifiedIds.map(() => "?").join(", ")})
                 AND status IN ('sent', 'failed')
                 AND created_at < ?
                 AND updated_at < ?
               RETURNING id`,
            )
            .all(...verifiedIds, cutoffIso, cutoffIso);

    const remaining = db
      .query<{ readonly more: number }, string[]>(
        `SELECT 1 AS more FROM messages WHERE ${whereSql} LIMIT 1`,
      )
      .get(...whereParams);

    return buildRetentionDeleteResult(
      plan,
      verifiedIds.length,
      deletedRows,
      remaining !== null,
    );
  })();
}
