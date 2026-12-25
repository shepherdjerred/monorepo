import { isDeepStrictEqual } from "node:util";
import {
  flagDeployments,
  type FlagDeployment,
} from "@shepherdjerred/feature-flags/deployments.ts";
import {
  evaluateBoolean,
  type FlagValue,
} from "@shepherdjerred/feature-flags/evaluate.ts";
import { projectDeploymentFlags } from "@shepherdjerred/feature-flags/project-deployment.ts";
import { unreadFlagDocuments } from "@shepherdjerred/feature-flags/unread-documents.ts";
import { Prisma, type PrismaClient } from "#generated/prisma/client.ts";
import type { FlagsActor } from "./audit.ts";
import {
  buildAuditRow,
  bumpDeploymentRevision,
  ensureAuditStartedAt,
  insertCreatedFlags,
  listDeploymentSummaries,
  loadFlags,
  lockAndGateRevision,
  lockDeploymentRevision,
  PostgresFlagAuditLog,
  type PendingAuditRow,
} from "./postgres-audit.ts";
import {
  createFlagsPool,
  createPrismaClientOn,
  FLAGS_SERVING_LIMITS,
} from "./readiness/postgres-pool.ts";
import { createReadRecovery } from "./readiness/read-recovery.ts";
import type { FlagsAuditRepository, FlagsRepository } from "./repository.ts";
import {
  batchFailure,
  duplicateKey,
  findMissingKeys,
  finishCreateMissing,
  finishRetire,
  NO_READ_RECOVERY,
  revisionFailure,
  toCachedDeployment,
  type ApplyFailure,
  type CachedDeployment,
  type DeploymentDocument,
  type DeploymentSummary,
  type FlagStoreOptions,
  type ReadRecovery,
  type RetireFailure,
} from "./store-shared.ts";

/**
 * Flags store backed by PostgreSQL through Prisma 7 (`@prisma/adapter-pg`).
 * Preserves the exact semantics of the SQLite `FlagStore`: per-revision
 * document caching invalidated on writes and external revision bumps,
 * bytewise (`COLLATE "C"`) ordering, optimistic revision locking, and
 * transactional audit rows.
 */
export class PostgresFlagsStore implements FlagsRepository {
  readonly audit: FlagsAuditRepository;
  private readonly documentCache = new Map<string, CachedDeployment>();

  private constructor(
    private readonly prisma: PrismaClient,
    private readonly now: () => Date,
    private readonly ownsClient: boolean,
    readonly recovery: ReadRecovery,
  ) {
    this.audit = new PostgresFlagAuditLog(prisma);
  }

  static async open(
    databaseUrl: string,
    { now = () => new Date() }: FlagStoreOptions = {},
  ): Promise<PostgresFlagsStore> {
    const pool = createFlagsPool(databaseUrl, FLAGS_SERVING_LIMITS);
    const prisma = createPrismaClientOn(pool);
    try {
      await ensureAuditStartedAt(prisma, now);
      const recovery = createReadRecovery(pool);
      return new PostgresFlagsStore(prisma, now, true, recovery);
    } catch (error) {
      await prisma.$disconnect();
      throw error;
    }
  }

  static async fromClient(
    prisma: PrismaClient,
    {
      now = () => new Date(),
      ownsClient = false,
    }: FlagStoreOptions & { readonly ownsClient?: boolean } = {},
  ): Promise<PostgresFlagsStore> {
    await ensureAuditStartedAt(prisma, now);
    // The caller's pool is unknown here, so its reads are not repeated.
    return new PostgresFlagsStore(prisma, now, ownsClient, NO_READ_RECOVERY);
  }

  async missingDeployments(
    deployments: readonly FlagDeployment[] = flagDeployments,
  ): Promise<FlagDeployment[]> {
    const summaries = await this.list();
    const stored = new Set(summaries.map((summary) => summary.id));
    return deployments.filter((deployment) => !stored.has(deployment.id));
  }

  async close(): Promise<void> {
    this.documentCache.clear();
    if (this.ownsClient) {
      await this.prisma.$disconnect();
    }
  }

  private async insertDeploymentIfAbsent(
    id: string,
    flags: readonly FlagValue[],
    actor: FlagsActor,
  ): Promise<boolean> {
    const inserted = await this.prisma.$transaction(async (tx) => {
      const created = await tx.$queryRaw<{ readonly id: string }[]>(
        Prisma.sql`INSERT INTO deployment (id, revision) VALUES (${id}, 1) ON CONFLICT (id) DO NOTHING RETURNING id`,
      );
      if (created.length === 0) return false;
      await insertCreatedFlags(tx, {
        deploymentId: id,
        flags,
        actor,
        revisionAfter: 1,
        now: this.now,
      });
      return true;
    });
    if (inserted) this.documentCache.delete(id);
    return inserted;
  }

  async seedFromInventory(actor: FlagsActor): Promise<{
    readonly seeded: readonly string[];
  }> {
    const seeded: string[] = [];
    for (const deployment of flagDeployments) {
      const flags = projectDeploymentFlags(deployment);
      if (await this.insertDeploymentIfAbsent(deployment.id, flags, actor)) {
        seeded.push(deployment.id);
      } else {
        const created = await this.createMissing(deployment.id, flags, actor);
        if (!created.ok) {
          throw new Error(
            `failed to seed missing flags for ${deployment.id}: ${created.failure.kind}`,
          );
        }
      }
    }
    return { seeded };
  }

  async seedDocuments(
    documents: readonly { id: string; flags: readonly FlagValue[] }[],
    actor: FlagsActor,
  ): Promise<{ readonly seeded: readonly string[] }> {
    const seeded: string[] = [];
    for (const document of documents) {
      if (
        await this.insertDeploymentIfAbsent(document.id, document.flags, actor)
      ) {
        seeded.push(document.id);
      }
    }
    return { seeded };
  }

  unreadDocuments() {
    return unreadFlagDocuments();
  }

  async list(): Promise<DeploymentSummary[]> {
    return listDeploymentSummaries(this.prisma);
  }

  async revision(id: string): Promise<number | undefined> {
    const row = await this.prisma.deployment.findUnique({
      where: { id },
      select: { revision: true },
    });
    return row === null ? undefined : row.revision;
  }

  private async cachedDeployment(
    id: string,
  ): Promise<CachedDeployment | undefined> {
    const revision = await this.revision(id);
    if (revision === undefined) {
      this.documentCache.delete(id);
      return undefined;
    }
    const cached = this.documentCache.get(id);
    if (cached?.document.revision === revision) {
      return cached;
    }
    const flags = await loadFlags(this.prisma, id);
    const entry = toCachedDeployment(id, revision, flags);
    this.documentCache.set(id, entry);
    return entry;
  }

  async document(id: string): Promise<DeploymentDocument | undefined> {
    const cached = await this.cachedDeployment(id);
    return cached?.document;
  }

  async flag(
    id: string,
    key: string,
  ): Promise<
    { readonly revision: number; readonly flag: FlagValue } | undefined
  > {
    const cached = await this.cachedDeployment(id);
    if (cached === undefined) return undefined;
    const flag = cached.byKey.get(key);
    return flag === undefined
      ? undefined
      : { revision: cached.document.revision, flag };
  }

  async apply(
    id: string,
    expectedRevision: number,
    flags: readonly FlagValue[],
    actor: FlagsActor,
  ): Promise<
    | { readonly ok: true; readonly revision: number }
    | { readonly ok: false; readonly failure: ApplyFailure }
  > {
    const refused = batchFailure(flags);
    if (refused !== undefined) return { ok: false, failure: refused };

    const result = await this.prisma.$transaction(async (tx) => {
      const gate = await lockAndGateRevision(tx, id, expectedRevision);
      if (gate.kind !== "current") return gate;
      const stored = new Map(
        gate.document.flags.map((flag) => [flag.key, flag]),
      );
      const auditRows: PendingAuditRow[] = [];
      for (const flag of flags) {
        const body = JSON.stringify(flag);
        await tx.$executeRaw(
          Prisma.sql`
            INSERT INTO flag (deployment_id, key, body)
            VALUES (${id}, ${flag.key}, ${body})
            ON CONFLICT (deployment_id, key) DO UPDATE SET body = EXCLUDED.body
          `,
        );
        const before = stored.get(flag.key);
        if (before !== undefined && isDeepStrictEqual(before, flag)) continue;
        auditRows.push(
          buildAuditRow(this.now, {
            deploymentId: id,
            key: flag.key,
            action: before === undefined ? "create" : "update",
            actor,
            revisionAfter: expectedRevision + 1,
            before: before ?? null,
            after: flag,
          }),
        );
      }
      if (auditRows.length > 0) {
        await tx.flagAudit.createMany({ data: auditRows });
      }
      await bumpDeploymentRevision(tx, id, expectedRevision, "apply");
      return { kind: "written" as const, revision: expectedRevision + 1 };
    });

    if (result.kind === "written") {
      this.documentCache.delete(id);
      return { ok: true, revision: result.revision };
    }
    return revisionFailure(result);
  }

  async createMissing(
    id: string,
    flags: readonly FlagValue[],
    actor: FlagsActor,
  ): Promise<
    | {
        readonly ok: true;
        readonly revision: number;
        readonly created: readonly string[];
      }
    | { readonly ok: false; readonly failure: ApplyFailure }
  > {
    const refused = batchFailure(flags);
    if (refused !== undefined) return { ok: false, failure: refused };

    const result = await this.prisma.$transaction(async (tx) => {
      const revision = await lockDeploymentRevision(tx, id);
      if (revision === undefined) return { kind: "unknown" as const };
      const existing = await tx.flag.findMany({
        where: { deploymentId: id },
        select: { key: true },
      });
      const present = new Set(existing.map((item) => item.key));
      const toCreate = flags.filter((flag) => !present.has(flag.key));
      if (toCreate.length === 0) {
        return { kind: "unchanged" as const, revision };
      }
      await insertCreatedFlags(tx, {
        deploymentId: id,
        flags: toCreate,
        actor,
        revisionAfter: revision + 1,
        now: this.now,
      });
      const updated = await tx.$executeRaw(
        Prisma.sql`UPDATE deployment SET revision = revision + 1 WHERE id = ${id}`,
      );
      if (updated !== 1) {
        throw new Error(`deployment ${id} disappeared during create-missing`);
      }
      return {
        kind: "created" as const,
        revision: revision + 1,
        created: toCreate.map((flag) => flag.key),
      };
    });

    return finishCreateMissing(result, () => {
      this.documentCache.delete(id);
    });
  }

  async retire(
    id: string,
    expectedRevision: number,
    keys: readonly string[],
    actor: FlagsActor,
  ): Promise<
    | { readonly ok: true; readonly revision: number }
    | { readonly ok: false; readonly failure: RetireFailure }
  > {
    const duplicate = duplicateKey(keys.map((key) => ({ key })));
    if (duplicate !== undefined) {
      return { ok: false, failure: { kind: "duplicate-key", key: duplicate } };
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const gate = await lockAndGateRevision(tx, id, expectedRevision);
      if (gate.kind !== "current") return gate;
      const { present, missing } = findMissingKeys(gate.document.flags, keys);
      if (missing.length > 0) {
        return { kind: "missing" as const, keys: missing };
      }
      if (keys.length > 0) {
        await tx.flagAudit.createMany({
          data: keys.map((key) =>
            buildAuditRow(this.now, {
              deploymentId: id,
              key,
              action: "retire",
              actor,
              revisionAfter: expectedRevision + 1,
              before: present.get(key) ?? null,
              after: null,
            }),
          ),
        });
        await tx.flag.deleteMany({
          where: { deploymentId: id, key: { in: [...keys] } },
        });
      }
      await bumpDeploymentRevision(tx, id, expectedRevision, "retire");
      return { kind: "retired" as const, revision: expectedRevision + 1 };
    });

    return finishRetire(result, () => {
      this.documentCache.delete(id);
    });
  }

  async evaluate(
    id: string,
    key: string,
    context: Readonly<Record<string, string>>,
  ) {
    const cached = await this.cachedDeployment(id);
    if (cached === undefined) return { kind: "unknown-deployment" as const };
    const flag = cached.byKey.get(key);
    return flag === undefined
      ? { kind: "missing" as const }
      : evaluateBoolean([flag], key, context);
  }
}
