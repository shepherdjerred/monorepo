import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "#generated/prisma/client.ts";
import type { ManualLinkRecord } from "#domain/resolver.ts";
import {
  normalizeShortSlug,
  type UpsertManualLinkInput,
} from "#shared/contract.ts";
import type { SeedEntry } from "./config.ts";

type AuditAction = "created" | "updated" | "deleted";

type AuditEventRecord = {
  readonly id: number;
  readonly short: string;
  readonly action: AuditAction;
  readonly actor: string;
  readonly previousTargetUrl: string | null;
  readonly targetUrl: string | null;
  readonly occurredAt: Date;
};

type ListAuditOptions = {
  readonly short?: string | undefined;
  readonly limit?: number | undefined;
  readonly cursor?: number | undefined;
};

type AuditPageRecord = {
  readonly events: readonly AuditEventRecord[];
  readonly nextCursor: number | null;
};

function parseAuditAction(value: string): AuditAction {
  if (value === "created" || value === "updated" || value === "deleted") {
    return value;
  }
  throw new Error(`Unknown manual link audit action: ${value}`);
}

export type ManualLinkRepository = {
  readonly list: () => Promise<ManualLinkRecord[]>;
  readonly findByShort: (short: string) => Promise<ManualLinkRecord | null>;
  readonly upsert: (
    input: UpsertManualLinkInput,
    createdBy: string,
  ) => Promise<ManualLinkRecord>;
  readonly delete: (short: string, deletedBy?: string) => Promise<boolean>;
  readonly listAudit: (options?: ListAuditOptions) => Promise<AuditPageRecord>;
  readonly recordClick: (short: string) => Promise<void>;
  readonly ping: () => Promise<boolean>;
  readonly seedIfMissing: (entries: readonly SeedEntry[]) => Promise<number>;
  readonly close: () => Promise<void>;
};

export function createDatabase(connectionString: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
}

export function createPrismaManualLinkRepository(
  prisma: PrismaClient,
): ManualLinkRepository {
  return {
    list: async () => prisma.manualLink.findMany({ orderBy: { short: "asc" } }),

    findByShort: async (short) =>
      prisma.manualLink.findUnique({
        where: { short: normalizeShortSlug(short) },
      }),

    upsert: async (input, createdBy) => {
      const normalizedShort = normalizeShortSlug(input.short);
      return prisma.$transaction(async (tx) => {
        const existing = await tx.manualLink.findUnique({
          where: { short: normalizedShort },
        });
        const saved = await tx.manualLink.upsert({
          where: { short: normalizedShort },
          create: {
            short: normalizedShort,
            targetUrl: input.targetUrl,
            createdBy,
          },
          update: {
            targetUrl: input.targetUrl,
            createdBy,
          },
        });
        await tx.manualLinkAudit.create({
          data: {
            short: normalizedShort,
            action: existing === null ? "created" : "updated",
            actor: createdBy,
            previousTargetUrl: existing?.targetUrl ?? null,
            targetUrl: saved.targetUrl,
          },
        });
        return saved;
      });
    },

    delete: async (short, deletedBy = "manual") => {
      const normalizedShort = normalizeShortSlug(short);
      return prisma.$transaction(async (tx) => {
        const existing = await tx.manualLink.findUnique({
          where: { short: normalizedShort },
        });
        if (existing === null) {
          return false;
        }
        await tx.manualLink.delete({ where: { short: normalizedShort } });
        await tx.manualLinkAudit.create({
          data: {
            short: normalizedShort,
            action: "deleted",
            actor: deletedBy,
            previousTargetUrl: existing.targetUrl,
            targetUrl: null,
          },
        });
        return true;
      });
    },

    listAudit: async (options) => {
      const limit = Math.min(Math.max(options?.limit ?? 50, 1), 100);
      const short =
        options?.short === undefined
          ? undefined
          : normalizeShortSlug(options.short);
      const rows = await prisma.manualLinkAudit.findMany({
        where: {
          ...(short === undefined ? {} : { short }),
          ...(options?.cursor === undefined
            ? {}
            : { id: { lt: options.cursor } }),
        },
        orderBy: { id: "desc" },
        take: limit + 1,
      });
      const hasMore = rows.length > limit;
      const page = hasMore ? rows.slice(0, limit) : rows;
      const events = page.map((row) => ({
        id: row.id,
        short: row.short,
        action: parseAuditAction(row.action),
        actor: row.actor,
        previousTargetUrl: row.previousTargetUrl,
        targetUrl: row.targetUrl,
        occurredAt: row.occurredAt,
      }));
      const last = events.at(-1);
      return {
        events,
        nextCursor: hasMore && last !== undefined ? last.id : null,
      };
    },

    recordClick: async (short) => {
      await prisma.manualLink.updateMany({
        where: { short: normalizeShortSlug(short) },
        data: {
          clicks: { increment: 1 },
          lastClickedAt: new Date(),
        },
      });
    },

    ping: async () => {
      try {
        await prisma.$queryRaw`SELECT 1`;
        return true;
      } catch {
        return false;
      }
    },

    seedIfMissing: async (entries) => {
      if (entries.length === 0) {
        return 0;
      }
      const now = new Date();
      const result = await prisma.manualLink.createMany({
        data: entries.map((entry) => ({
          short: normalizeShortSlug(entry.short),
          targetUrl: entry.targetUrl,
          createdBy: entry.createdBy,
          updatedAt: now,
        })),
        skipDuplicates: true,
      });
      return result.count;
    },

    close: async () => {
      await prisma.$disconnect();
    },
  };
}

export function createInMemoryManualLinkRepository(options?: {
  readonly initial?: readonly SeedEntry[];
  readonly healthy?: () => boolean;
}): ManualLinkRepository {
  const store = new Map<string, ManualLinkRecord>();
  const audit: AuditEventRecord[] = [];
  let nextAuditId = 0;
  const isHealthy = options?.healthy ?? (() => true);

  for (const entry of options?.initial ?? []) {
    const short = normalizeShortSlug(entry.short);
    if (!store.has(short)) {
      const now = new Date();
      store.set(short, {
        short,
        targetUrl: entry.targetUrl,
        createdBy: entry.createdBy,
        clicks: 0,
        lastClickedAt: null,
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  return {
    list: () =>
      Promise.resolve(
        [...store.values()].sort((left, right) =>
          left.short.localeCompare(right.short),
        ),
      ),

    findByShort: (short) =>
      Promise.resolve(store.get(normalizeShortSlug(short)) ?? null),

    upsert: (input, createdBy) => {
      const short = normalizeShortSlug(input.short);
      const now = new Date();
      const existing = store.get(short);
      const updated: ManualLinkRecord =
        existing === undefined
          ? {
              short,
              targetUrl: input.targetUrl,
              createdBy,
              clicks: 0,
              lastClickedAt: null,
              createdAt: now,
              updatedAt: now,
            }
          : {
              ...existing,
              targetUrl: input.targetUrl,
              createdBy,
              updatedAt: now,
            };
      store.set(short, updated);
      nextAuditId += 1;
      audit.push({
        id: nextAuditId,
        short,
        action: existing === undefined ? "created" : "updated",
        actor: createdBy,
        previousTargetUrl: existing?.targetUrl ?? null,
        targetUrl: updated.targetUrl,
        occurredAt: now,
      });
      return Promise.resolve(updated);
    },

    delete: (short, deletedBy = "manual") => {
      const key = normalizeShortSlug(short);
      const existing = store.get(key);
      if (existing === undefined) {
        return Promise.resolve(false);
      }
      store.delete(key);
      nextAuditId += 1;
      audit.push({
        id: nextAuditId,
        short: key,
        action: "deleted",
        actor: deletedBy,
        previousTargetUrl: existing.targetUrl,
        targetUrl: null,
        occurredAt: new Date(),
      });
      return Promise.resolve(true);
    },

    listAudit: (listOptions) => {
      const limit = Math.min(Math.max(listOptions?.limit ?? 50, 1), 100);
      const short =
        listOptions?.short === undefined
          ? undefined
          : normalizeShortSlug(listOptions.short);
      const cursor = listOptions?.cursor;
      const filtered = audit
        .filter(
          (entry) =>
            (short === undefined || entry.short === short) &&
            (cursor === undefined || entry.id < cursor),
        )
        .toSorted((left, right) => right.id - left.id);
      const hasMore = filtered.length > limit;
      const events = hasMore ? filtered.slice(0, limit) : filtered;
      const last = events.at(-1);
      return Promise.resolve({
        events,
        nextCursor: hasMore && last !== undefined ? last.id : null,
      });
    },

    recordClick: (short) => {
      const key = normalizeShortSlug(short);
      const existing = store.get(key);
      if (existing !== undefined) {
        store.set(key, {
          ...existing,
          clicks: existing.clicks + 1,
          lastClickedAt: new Date(),
        });
      }
      return Promise.resolve();
    },

    ping: () => Promise.resolve(isHealthy()),

    seedIfMissing: (entries) => {
      let inserted = 0;
      const now = new Date();
      for (const entry of entries) {
        const short = normalizeShortSlug(entry.short);
        if (!store.has(short)) {
          store.set(short, {
            short,
            targetUrl: entry.targetUrl,
            createdBy: entry.createdBy,
            clicks: 0,
            lastClickedAt: null,
            createdAt: now,
            updatedAt: now,
          });
          inserted += 1;
        }
      }
      return Promise.resolve(inserted);
    },

    close: () => Promise.resolve(),
  };
}
