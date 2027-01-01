import type {
  ScoutUserId,
  DiscordGuildId,
  ReportAiQuotaSnapshot,
} from "@scout-for-lol/data";
import {
  ExploreQuotaSnapshotSchema,
  ReportAiQuotaSnapshotSchema,
} from "@scout-for-lol/data";
import type { ExplorePool } from "#src/config/explore-policy-definition.ts";
import { exploreQuotaLimits } from "#src/config/dynamic.ts";
import {
  EXPLORE_MAX_ACTIVE_RUNS,
  exploreQuotaRules,
  type ExploreQuotaRule,
} from "#src/configuration/explore-quota.ts";
import {
  REPORT_AI_MAX_ACTIVE_RUNS,
  REPORT_AI_QUOTA_RULES,
} from "#src/configuration/report-ai-quota.ts";
import type { ExploreRateLimitIdentity } from "#src/explore/rate-limit.ts";
import {
  inGameCoachQuotaRejection,
  startOfWindow,
  type DurableQuotaRejection,
  type QuotaClient,
} from "#src/explore/spending/in-game-quota.ts";
import { QUOTA_WINDOW_MS } from "#src/utils/quota-buckets.ts";
import {
  prisma,
  type Db,
  type ExtendedPrismaClient,
} from "#src/database/index.ts";

const ACTIVE_STATUSES = ["PENDING", "RUNNING"];

/**
 * Which allowance admits an Explore turn. `in_game` is a turn the shared
 * in-game profile runs (`coach/execution-profile.ts`): its projected context
 * put the player in champion select or a game.
 */
export type ExploreQuotaAllowance = "explore" | "in_game";

async function countSince(input: {
  database: QuotaClient;
  kind: "explore" | "report-ai";
  since: Date;
  ownerId?: ScoutUserId;
  guildId?: DiscordGuildId;
  pool?: ExplorePool;
}): Promise<number> {
  return await input.database.scoutInteractiveRun.count({
    where: {
      kind: input.kind,
      quotaExempt: false,
      createdAt: { gte: input.since },
      OR: [
        { state: { in: ACTIVE_STATUSES } },
        { providerAttemptAt: { not: null } },
      ],
      ...(input.ownerId === undefined ? {} : { ownerId: input.ownerId }),
      ...(input.guildId === undefined ? {} : { guildId: input.guildId }),
      ...(input.pool === undefined ? {} : { pool: input.pool }),
    },
  });
}

/**
 * Whose questions an Explore rule counts. A person's window counts all of
 * theirs, whichever pool admitted them, so joining or leaving a server grants
 * no second allowance; a shared window counts its own pool.
 */
function explorePopulation(
  scope: ExploreQuotaRule["scope"],
  identity: ExploreRateLimitIdentity,
): { ownerId: ScoutUserId } | { pool: ExplorePool } {
  return scope === "user"
    ? { ownerId: identity.userId }
    : { pool: identity.pool };
}

export async function durableExploreQuotaRejection(
  identity: ExploreRateLimitIdentity,
  now = Date.now(),
  database: QuotaClient = prisma,
  allowance: ExploreQuotaAllowance = "explore",
): Promise<DurableQuotaRejection | null> {
  const active = await database.scoutInteractiveRun.count({
    where: {
      kind: "explore",
      pool: identity.pool,
      state: { in: ACTIVE_STATUSES },
    },
  });
  if (active >= EXPLORE_MAX_ACTIVE_RUNS[identity.pool]) {
    return {
      reason: "Explore is busy right now. Try again shortly.",
      retryAfterSeconds: 30,
    };
  }
  if (
    (await database.scoutInteractiveRun.count({
      where: {
        kind: "explore",
        ownerId: identity.userId,
        state: { in: ACTIVE_STATUSES },
      },
    })) > 0
  ) {
    return {
      reason: "You already have an Explore answer running.",
      retryAfterSeconds: 30,
    };
  }
  if (allowance === "in_game") {
    return await inGameCoachQuotaRejection(identity, now, database);
  }
  // Every user window is checked before any global one, so a person at their
  // own ceiling is told so rather than that Explore is busy.
  for (const rule of exploreQuotaRules(exploreQuotaLimits(identity.pool))) {
    const durationMs = QUOTA_WINDOW_MS[rule.window];
    const start = startOfWindow(now, durationMs);
    const used = await countSince({
      database,
      kind: "explore",
      since: start,
      ...explorePopulation(rule.scope, identity),
    });
    if (used >= rule.limit) {
      const subject = rule.scope === "user" ? "You have" : "Explore has";
      return {
        reason: `${subject} used ${used.toString()} of ${rule.limit.toString()} questions for this ${rule.window}.`,
        retryAfterSeconds: Math.max(
          1,
          Math.ceil((start.getTime() + durationMs - now) / 1000),
        ),
      };
    }
  }
  return null;
}

/** The UI reads the same persistent counters and policy as reservation. */
export async function durableExploreQuotaStatus(
  identity: ExploreRateLimitIdentity,
  now = Date.now(),
  database: QuotaClient = prisma,
) {
  const rules = exploreQuotaRules(exploreQuotaLimits(identity.pool));
  const quota = await Promise.all(
    rules.map(async (rule) => {
      const durationMs = QUOTA_WINDOW_MS[rule.window];
      const start = startOfWindow(now, durationMs);
      const used = await countSince({
        database,
        kind: "explore",
        since: start,
        ...explorePopulation(rule.scope, identity),
      });
      return ExploreQuotaSnapshotSchema.parse({
        scope: rule.scope,
        window: rule.window,
        used,
        limit: rule.limit,
        remaining: Math.max(0, rule.limit - used),
        resetsAt: new Date(start.getTime() + durationMs).toISOString(),
      });
    }),
  );
  return { quota };
}

export type ReportAiRateLimitIdentity = {
  userId: ScoutUserId;
  guildId: DiscordGuildId;
};

type ReportAiQuotaStatus = {
  quota: ReportAiQuotaSnapshot[];
  activeRun: boolean;
};

async function countReportAiRuleUsage(
  database: QuotaClient,
  identity: ReportAiRateLimitIdentity,
  rule: (typeof REPORT_AI_QUOTA_RULES)[number],
  now: number,
): Promise<{ durationMs: number; start: Date; used: number }> {
  const durationMs = QUOTA_WINDOW_MS[rule.window];
  const start = startOfWindow(now, durationMs);
  const used = await countSince({
    database,
    kind: "report-ai",
    since: start,
    ...(rule.scope === "global" ? {} : { guildId: identity.guildId }),
    ...(rule.scope === "user_guild" ? { ownerId: identity.userId } : {}),
  });
  return { durationMs, start, used };
}

/** The UI and Report-AI stream read the same persistent counters as reservation. */
export async function durableReportAiQuotaStatus(
  identity: ReportAiRateLimitIdentity,
  options: {
    exempt?: boolean;
    now?: number;
    database?: QuotaClient;
  } = {},
): Promise<ReportAiQuotaStatus> {
  const now = options.now ?? Date.now();
  const database = options.database ?? prisma;
  const [activeCount, quota] = await Promise.all([
    database.scoutInteractiveRun.count({
      where: {
        kind: "report-ai",
        ownerId: identity.userId,
        guildId: identity.guildId,
        state: { in: ACTIVE_STATUSES },
      },
    }),
    options.exempt === true
      ? Promise.resolve<ReportAiQuotaSnapshot[]>([])
      : Promise.all(
          REPORT_AI_QUOTA_RULES.map(async (rule) => {
            const { durationMs, start, used } = await countReportAiRuleUsage(
              database,
              identity,
              rule,
              now,
            );
            return ReportAiQuotaSnapshotSchema.parse({
              scope: rule.scope,
              window: rule.window,
              used,
              limit: rule.limit,
              remaining: Math.max(0, rule.limit - used),
              resetsAt: new Date(start.getTime() + durationMs).toISOString(),
            });
          }),
        ),
  ]);
  return { quota, activeRun: activeCount > 0 };
}

export async function durableReportAiQuotaRejection(
  identity: ReportAiRateLimitIdentity,
  exempt: boolean,
  now = Date.now(),
  database: QuotaClient = prisma,
): Promise<DurableQuotaRejection | null> {
  const active = await database.scoutInteractiveRun.count({
    where: {
      kind: "report-ai",
      state: { in: ACTIVE_STATUSES },
    },
  });
  if (active >= REPORT_AI_MAX_ACTIVE_RUNS) {
    return {
      reason: "AI report editing is busy. Try again shortly.",
      retryAfterSeconds: 60,
    };
  }
  const sameIdentityActive = await database.scoutInteractiveRun.count({
    where: {
      kind: "report-ai",
      ownerId: identity.userId,
      guildId: identity.guildId,
      state: { in: ACTIVE_STATUSES },
    },
  });
  if (sameIdentityActive > 0) {
    return {
      reason: "An AI report edit is already running for this server.",
      retryAfterSeconds: 60,
    };
  }
  if (exempt) return null;

  for (const rule of REPORT_AI_QUOTA_RULES) {
    const { durationMs, start, used } = await countReportAiRuleUsage(
      database,
      identity,
      rule,
      now,
    );
    if (used >= rule.limit) {
      return {
        reason: "AI report editing quota is exhausted for this time window.",
        retryAfterSeconds: Math.max(
          1,
          Math.ceil((start.getTime() + durationMs - now) / 1000),
        ),
      };
    }
  }
  return null;
}

async function lockQuotaScope(
  database: Pick<Db, "$executeRaw">,
  scope: string,
): Promise<void> {
  await database.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('scout-interactive-quota'), hashtext(${scope}))`;
}

export async function lockDurableExploreConversation(
  database: Pick<Db, "$executeRaw">,
  conversationId: string,
): Promise<void> {
  await lockQuotaScope(database, `explore:conversation:${conversationId}`);
}

export async function durableExploreReservationRejection(input: {
  database: Db;
  identity: ExploreRateLimitIdentity;
  conversationId: string;
  now?: number;
  allowance?: ExploreQuotaAllowance;
}): Promise<DurableQuotaRejection | null> {
  await lockQuotaScope(input.database, "explore:global");
  await lockQuotaScope(input.database, `explore:user:${input.identity.userId}`);
  await lockDurableExploreConversation(input.database, input.conversationId);
  const activeConversationRun =
    await input.database.scoutInteractiveRun.findFirst({
      where: {
        kind: "explore",
        conversationId: input.conversationId,
        state: { in: ACTIVE_STATUSES },
      },
      select: { id: true },
    });
  if (activeConversationRun !== null) {
    return {
      reason: "This conversation already has an answer running.",
      retryAfterSeconds: 30,
    };
  }
  return await durableExploreQuotaRejection(
    input.identity,
    input.now,
    input.database,
    input.allowance,
  );
}

export async function createDurableExploreRunReservation(input: {
  database: Db;
  id: string;
  identity: ExploreRateLimitIdentity;
  conversationId: string;
  payload: string;
  allowance?: ExploreQuotaAllowance;
}): Promise<void> {
  await input.database.scoutInteractiveRun.create({
    data: {
      id: input.id,
      kind: "explore",
      ownerId: input.identity.userId,
      pool: input.identity.pool,
      conversationId: input.conversationId,
      payload: input.payload,
      // An in-game turn spends its own allowance, counted from its audit row,
      // so it stays out of Explore's question windows.
      quotaExempt: input.allowance === "in_game",
    },
  });
}

export async function reserveDurableExploreRun(input: {
  id: string;
  identity: ExploreRateLimitIdentity;
  conversationId: string;
  payload: string;
  now?: number;
  database?: ExtendedPrismaClient;
}): Promise<DurableQuotaRejection | null> {
  const database = input.database ?? prisma;
  return await database.$transaction(async (tx) => {
    const rejection = await durableExploreReservationRejection({
      database: tx,
      identity: input.identity,
      conversationId: input.conversationId,
      ...(input.now === undefined ? {} : { now: input.now }),
    });
    if (rejection !== null) return rejection;
    await createDurableExploreRunReservation({
      database: tx,
      id: input.id,
      identity: input.identity,
      conversationId: input.conversationId,
      payload: input.payload,
    });
    return null;
  });
}

export async function reserveDurableReportAiRun(input: {
  id: string;
  identity: ReportAiRateLimitIdentity;
  exempt: boolean;
  payload: string;
  now?: number;
  database?: ExtendedPrismaClient;
}): Promise<DurableQuotaRejection | null> {
  const database = input.database ?? prisma;
  return await database.$transaction(async (tx) => {
    await lockQuotaScope(tx, "report-ai:global");
    await lockQuotaScope(tx, `report-ai:guild:${input.identity.guildId}`);
    await lockQuotaScope(
      tx,
      `report-ai:identity:${input.identity.userId}:${input.identity.guildId}`,
    );
    const rejection = await durableReportAiQuotaRejection(
      input.identity,
      input.exempt,
      input.now,
      tx,
    );
    if (rejection !== null) return rejection;
    await tx.scoutInteractiveRun.create({
      data: {
        id: input.id,
        kind: "report-ai",
        ownerId: input.identity.userId,
        guildId: input.identity.guildId,
        quotaExempt: input.exempt,
        payload: input.payload,
      },
    });
    return null;
  });
}
