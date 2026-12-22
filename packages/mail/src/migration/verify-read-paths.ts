import { MESSAGE_STATUSES } from "@shepherdjerred/mail/shared/contract.ts";
import type { RelayOverviewMetadata } from "@shepherdjerred/mail/server/store-queries.ts";
import type { MailRepository } from "@shepherdjerred/mail/server/store-types.ts";
import type { MailSqliteSnapshot } from "./sqlite-to-postgres.ts";
import { forEachKeysetBatch } from "./streaming-parity.ts";

const READ_PATH_MESSAGE_BATCH = 200;

export type ReadPathParitySummary = {
  readonly checks: number;
  readonly mismatches: readonly string[];
};

const PROBE_RELAY_META: RelayOverviewMetadata = {
  enabled: true,
  upstreamHost: "smtp.fastmail.com",
  upstreamPort: 587,
  smtpListenerPort: 25,
  smtpTlsCertExpiresAt: null,
  retentionDays: 30,
};

type SnapshotMessageHeader = {
  readonly id: string;
  readonly client_id: string;
  readonly idempotency_key: string | null;
  readonly tag: string | null;
  readonly subject: string;
};

type ParityChecker = (
  name: string,
  read: (store: MailRepository) => Promise<unknown>,
) => Promise<void>;

async function checkMessageReadPaths(
  messages: readonly SnapshotMessageHeader[],
  assertEqual: ParityChecker,
  seenTags: Set<string>,
  seenQueries: Set<string>,
): Promise<void> {
  for (const msg of messages) {
    await assertEqual(
      `detail:${msg.id}`,
      async (s) => await s.getMessageDetail(msg.id),
    );
    await assertEqual(
      `receipt:${msg.client_id}:${msg.id}`,
      async (s) => await s.getReceipt(msg.client_id, msg.id),
    );
    if (msg.idempotency_key !== null) {
      const key = msg.idempotency_key;
      await assertEqual(
        `idempotency:${msg.client_id}:${key}`,
        async (s) => await s.findByIdempotencyKey(msg.client_id, key),
      );
    }
    if (msg.tag !== null && !seenTags.has(msg.tag)) {
      seenTags.add(msg.tag);
      const tag = msg.tag;
      await assertEqual(
        `listMessages:tag=${tag}`,
        async (s) => await s.listMessages({ tag, limit: 200 }),
      );
    }
    const token = msg.subject.trim().split(/\s+/u)[0];
    const lowered = token?.toLowerCase();
    if (
      lowered !== undefined &&
      lowered.length >= 3 &&
      seenQueries.size < 25 &&
      !seenQueries.has(lowered)
    ) {
      seenQueries.add(lowered);
      await assertEqual(
        `listMessages:q=${lowered}`,
        async (s) => await s.listMessages({ q: lowered, limit: 200 }),
      );
    }
  }
}

export async function compareReadPaths(
  snapshot: MailSqliteSnapshot,
  sqlite: MailRepository,
  postgres: MailRepository,
): Promise<ReadPathParitySummary> {
  const mismatches: string[] = [];
  let checks = 0;

  const assertEqual: ParityChecker = async (name, read) => {
    checks += 1;
    const [left, right] = await Promise.all([read(sqlite), read(postgres)]);
    if (!Bun.deepEquals(left, right, true)) {
      mismatches.push(name);
    }
  };

  await assertEqual("statusCounts", async (s) => await s.statusCounts());
  await assertEqual(
    "nextDueTimestamp",
    async (s) => await s.nextDueTimestamp(),
  );

  // bounded-small-table: distinct SMTP/HTTP client identifiers are a tiny static tenant set (<50 clients)
  const clientIds = snapshot.db
    .query<{ readonly client_id: string }, []>(
      "SELECT DISTINCT client_id FROM messages ORDER BY client_id ASC",
    )
    .all()
    .map((r) => r.client_id);

  const latestIso =
    snapshot.db
      .query<{ readonly latest: string | null }, []>(
        "SELECT MAX(updated_at) AS latest FROM messages",
      )
      .get()?.latest ?? "2026-12-16T00:00:00.000Z";

  await assertEqual(
    "overview",
    async (s) => await s.getOverview(PROBE_RELAY_META, clientIds, latestIso),
  );

  for (const status of ["all", "active", ...MESSAGE_STATUSES] as const) {
    await assertEqual(
      `listMessages:status=${status}`,
      async (s) => await s.listMessages({ status, limit: 200 }),
    );
  }

  for (const clientId of clientIds) {
    await assertEqual(
      `listMessages:client=${clientId}`,
      async (s) => await s.listMessages({ clientId, limit: 200 }),
    );
    await assertEqual(
      `countClientMessagesSince:${clientId}`,
      async (s) =>
        await s.countClientMessagesSince(clientId, "1970-01-01T00:00:00.000Z"),
    );
  }

  const firstPage = snapshot.db.query<SnapshotMessageHeader, [number]>(
    "SELECT id, client_id, idempotency_key, tag, subject FROM messages ORDER BY id ASC LIMIT ?",
  );
  const nextPage = snapshot.db.query<SnapshotMessageHeader, [string, number]>(
    "SELECT id, client_id, idempotency_key, tag, subject FROM messages WHERE id > ? ORDER BY id ASC LIMIT ?",
  );
  const seenTags = new Set<string>();
  const seenQueries = new Set<string>();

  await forEachKeysetBatch({
    batchSize: READ_PATH_MESSAGE_BATCH,
    fetchPage: (cursor: string | undefined, limit) =>
      cursor === undefined ? firstPage.all(limit) : nextPage.all(cursor, limit),
    getCursor: (row) => row.id,
    onBatch: async (batch) => {
      await checkMessageReadPaths(batch, assertEqual, seenTags, seenQueries);
    },
  });

  return { checks, mismatches };
}
