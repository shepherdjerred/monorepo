import { PrismaPg } from "@prisma/adapter-pg";
import type { FlagValue } from "@shepherdjerred/feature-flags/evaluate.ts";
import { Prisma, PrismaClient } from "#generated/prisma/client.ts";
import type { FlagAuditAction, FlagAuditEntry, FlagsActor } from "./audit.ts";
import type { FlagsAuditRepository } from "./repository.ts";
import {
  parseAuditBody,
  parseFlag,
  validateHistoryLimit,
  type DeploymentDocument,
  type DeploymentSummary,
} from "./store-shared.ts";

export type PostgresDb = PrismaClient | Prisma.TransactionClient;

type RevisionRow = { readonly revision: number };
type BodyRow = { readonly key: string; readonly body: string };
type SummaryRow = {
  readonly id: string;
  readonly revision: number;
  readonly flag_count: number;
};

const INT4_MAX = 2_147_483_647;

type AuditRawRow = {
  readonly id: number;
  readonly at: bigint;
  readonly deployment_id: string;
  readonly key: string;
  readonly action: string;
  readonly actor_kind: string;
  readonly actor_id: string;
  readonly revision_after: number;
  readonly before_body: string | null;
  readonly after_body: string | null;
};

export type PendingAuditRow = {
  readonly at: bigint;
  readonly deploymentId: string;
  readonly key: string;
  readonly action: FlagAuditAction;
  readonly actorKind: FlagsActor["kind"];
  readonly actorId: string;
  readonly revisionAfter: number;
  readonly beforeBody: string | null;
  readonly afterBody: string | null;
};

export function flagsPoolConfig(databaseUrl: string) {
  return {
    connectionString: databaseUrl,
    application_name: "flags",
    max: 25,
    connectionTimeoutMillis: 15_000,
    idleTimeoutMillis: 30_000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
  };
}

export function createFlagsPrismaClient(databaseUrl: string): PrismaClient {
  return new PrismaClient({
    adapter: new PrismaPg(flagsPoolConfig(databaseUrl), {
      onPoolError: (error) => {
        console.warn(
          JSON.stringify({
            message: "flags_database_idle_client_error",
            errorType: error.name,
          }),
        );
      },
    }),
  });
}

function parseAction(value: string): FlagAuditAction {
  if (value === "create" || value === "update" || value === "retire") {
    return value;
  }
  throw new Error(`unexpected flag_audit.action: ${value}`);
}

function parseActorKind(value: string): FlagsActor["kind"] {
  if (value === "human" || value === "machine" || value === "system") {
    return value;
  }
  throw new Error(`unexpected flag_audit.actor_kind: ${value}`);
}

function toSafeMillis(value: bigint): number {
  const millis = Number(value);
  if (!Number.isSafeInteger(millis)) {
    throw new TypeError(
      `flag_audit.at out of safe integer range: ${String(value)}`,
    );
  }
  return millis;
}

function toAuditEntry(row: AuditRawRow): FlagAuditEntry {
  return {
    id: row.id,
    at: new Date(toSafeMillis(row.at)),
    deploymentId: row.deployment_id,
    key: row.key,
    action: parseAction(row.action),
    actor: { kind: parseActorKind(row.actor_kind), id: row.actor_id },
    revisionAfter: row.revision_after,
    before: parseAuditBody(row.before_body),
    after: parseAuditBody(row.after_body),
  };
}

function toPrismaAuditEntry(row: {
  readonly id: number;
  readonly at: bigint;
  readonly deploymentId: string;
  readonly key: string;
  readonly action: FlagAuditAction;
  readonly actorKind: FlagsActor["kind"];
  readonly actorId: string;
  readonly revisionAfter: number;
  readonly beforeBody: string | null;
  readonly afterBody: string | null;
}): FlagAuditEntry {
  return {
    id: row.id,
    at: new Date(toSafeMillis(row.at)),
    deploymentId: row.deploymentId,
    key: row.key,
    action: row.action,
    actor: { kind: row.actorKind, id: row.actorId },
    revisionAfter: row.revisionAfter,
    before: parseAuditBody(row.beforeBody),
    after: parseAuditBody(row.afterBody),
  };
}

export function buildAuditRow(
  now: () => Date,
  entry: {
    readonly deploymentId: string;
    readonly key: string;
    readonly action: FlagAuditAction;
    readonly actor: FlagsActor;
    readonly revisionAfter: number;
    readonly before: FlagValue | null;
    readonly after: FlagValue | null;
  },
): PendingAuditRow {
  return {
    at: BigInt(now().getTime()),
    deploymentId: entry.deploymentId,
    key: entry.key,
    action: entry.action,
    actorKind: entry.actor.kind,
    actorId: entry.actor.id,
    revisionAfter: entry.revisionAfter,
    beforeBody: entry.before === null ? null : JSON.stringify(entry.before),
    afterBody: entry.after === null ? null : JSON.stringify(entry.after),
  };
}

export async function ensureAuditStartedAt(
  prisma: PrismaClient,
  now: () => Date,
): Promise<void> {
  await prisma.$executeRaw(
    Prisma.sql`INSERT INTO store_meta (name, value) VALUES ('audit_started_at', ${now().toISOString()}) ON CONFLICT (name) DO NOTHING`,
  );
}

export async function loadFlags(
  db: PostgresDb,
  deploymentId: string,
): Promise<FlagValue[]> {
  const rows = await db.$queryRaw<BodyRow[]>(
    Prisma.sql`SELECT key, body FROM flag WHERE deployment_id = ${deploymentId} ORDER BY key COLLATE "C"`,
  );
  return rows.map((row) => parseFlag(row.body, row.key));
}

export async function listDeploymentSummaries(
  prisma: PrismaClient,
): Promise<DeploymentSummary[]> {
  const rows = await prisma.$queryRaw<SummaryRow[]>(
    Prisma.sql`
      SELECT deployment.id AS id,
             deployment.revision AS revision,
             COUNT(flag.key)::int AS flag_count
      FROM deployment
      LEFT JOIN flag ON flag.deployment_id = deployment.id
      GROUP BY deployment.id, deployment.revision
      ORDER BY deployment.id COLLATE "C"
    `,
  );
  return rows.map((row) => ({
    id: row.id,
    revision: row.revision,
    flagCount: row.flag_count,
  }));
}

export async function lockDeploymentRevision(
  tx: Prisma.TransactionClient,
  id: string,
): Promise<number | undefined> {
  const rows = await tx.$queryRaw<RevisionRow[]>(
    Prisma.sql`SELECT revision FROM deployment WHERE id = ${id} FOR UPDATE`,
  );
  return rows[0]?.revision;
}

export async function lockAndGateRevision(
  tx: Prisma.TransactionClient,
  id: string,
  expectedRevision: number,
): Promise<
  | { readonly kind: "unknown" }
  | { readonly kind: "conflict"; readonly document: DeploymentDocument }
  | { readonly kind: "current"; readonly document: DeploymentDocument }
> {
  const revision = await lockDeploymentRevision(tx, id);
  if (revision === undefined) return { kind: "unknown" };
  const flags = await loadFlags(tx, id);
  const document: DeploymentDocument = { id, revision, flags };
  return revision === expectedRevision
    ? { kind: "current", document }
    : { kind: "conflict", document };
}

export async function bumpDeploymentRevision(
  tx: Prisma.TransactionClient,
  id: string,
  expectedRevision: number,
  action: "apply" | "retire",
): Promise<void> {
  const updated = await tx.$executeRaw(
    Prisma.sql`UPDATE deployment SET revision = revision + 1 WHERE id = ${id} AND revision = ${expectedRevision}`,
  );
  if (updated !== 1) {
    throw new Error(`deployment ${id} revision changed during ${action}`);
  }
}

export async function insertCreatedFlags(
  tx: Prisma.TransactionClient,
  input: {
    readonly deploymentId: string;
    readonly flags: readonly FlagValue[];
    readonly actor: FlagsActor;
    readonly revisionAfter: number;
    readonly now: () => Date;
  },
): Promise<void> {
  if (input.flags.length === 0) return;
  await tx.flag.createMany({
    data: input.flags.map((flag) => ({
      deploymentId: input.deploymentId,
      key: flag.key,
      body: JSON.stringify(flag),
    })),
  });
  await tx.flagAudit.createMany({
    data: input.flags.map((flag) =>
      buildAuditRow(input.now, {
        deploymentId: input.deploymentId,
        key: flag.key,
        action: "create",
        actor: input.actor,
        revisionAfter: input.revisionAfter,
        before: null,
        after: flag,
      }),
    ),
  });
}

export class PostgresFlagAuditLog implements FlagsAuditRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async startedAt(): Promise<Date> {
    const row = await this.prisma.storeMeta.findUnique({
      where: { name: "audit_started_at" },
      select: { value: true },
    });
    if (row === null) {
      throw new Error("store_meta.audit_started_at is missing");
    }
    return new Date(row.value);
  }

  async history(
    deploymentId: string,
    key: string,
    page: { readonly before?: number | undefined; readonly limit: number },
  ): Promise<{
    readonly entries: readonly FlagAuditEntry[];
    readonly nextBefore: number | null;
  }> {
    validateHistoryLimit(page.limit);
    const beforeFilter =
      page.before !== undefined && page.before <= INT4_MAX
        ? { id: { lt: page.before } }
        : {};
    const rows = await this.prisma.flagAudit.findMany({
      where: {
        deploymentId,
        key,
        ...beforeFilter,
      },
      orderBy: { id: "desc" },
      take: page.limit + 1,
    });
    const entries = rows
      .slice(0, page.limit)
      .map((row) => toPrismaAuditEntry(row));
    const last = entries.at(-1);
    return {
      entries,
      nextBefore:
        last !== undefined && rows.length > page.limit ? last.id : null,
    };
  }

  async createdAt(
    deploymentId: string,
    key: string,
  ): Promise<Date | undefined> {
    const row = await this.prisma.flagAudit.findFirst({
      where: { deploymentId, key, action: "create" },
      orderBy: { id: "desc" },
      select: { at: true },
    });
    return row === null ? undefined : new Date(toSafeMillis(row.at));
  }

  async lastChange(
    deploymentId: string,
    key: string,
  ): Promise<FlagAuditEntry | undefined> {
    const row = await this.prisma.flagAudit.findFirst({
      where: { deploymentId, key },
      orderBy: { id: "desc" },
    });
    return row === null ? undefined : toPrismaAuditEntry(row);
  }

  async archive(): Promise<FlagAuditEntry[]> {
    const rows = await this.prisma.$queryRaw<AuditRawRow[]>(
      Prisma.sql`
        SELECT flag_audit.id AS id,
               flag_audit.at AS at,
               flag_audit.deployment_id AS deployment_id,
               flag_audit.key AS key,
               flag_audit.action::text AS action,
               flag_audit.actor_kind::text AS actor_kind,
               flag_audit.actor_id AS actor_id,
               flag_audit.revision_after AS revision_after,
               flag_audit.before_body AS before_body,
               flag_audit.after_body AS after_body
        FROM flag_audit
        JOIN (
          SELECT MAX(id) AS id FROM flag_audit GROUP BY deployment_id, key
        ) AS latest ON latest.id = flag_audit.id
        WHERE flag_audit.action = 'retire'
          AND NOT EXISTS (
            SELECT 1 FROM flag
            WHERE flag.deployment_id = flag_audit.deployment_id
              AND flag.key = flag_audit.key
          )
        ORDER BY flag_audit.deployment_id COLLATE "C", flag_audit.key COLLATE "C"
      `,
    );
    return rows.map((row) => toAuditEntry(row));
  }
}
