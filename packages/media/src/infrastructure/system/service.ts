import type { MediaActor } from "#application/auth.ts";
import { requireOwner } from "#application/errors.ts";
import type { PlaybackCollector } from "#generated/prisma/client.ts";
import type { Database } from "#infrastructure/database.ts";
import type { PrismaAdminApplication } from "#infrastructure/admin-service.ts";
import type { CapacityAdministration } from "#infrastructure/capacity/service.ts";
import {
  playbackCollectionGap,
  playbackHoldUntil,
} from "#domain/household/playback.ts";
import {
  DEFAULT_STALE_LIBRARY_RULES,
  StaleLibraryRulesViewSchema,
  SystemOverviewSchema,
  UpdateStaleLibraryRulesSchema,
  type PlaybackCollectorStatus,
  type StaleLibraryRulesView,
  type SystemOverview,
  type UpdateStaleLibraryRules,
} from "#shared/system/contract.ts";

const RETENTION_POLICY_EVENT_KIND = "retention_age_policy_updated";
const ACTIVE_DOWNLOAD_STATES = [
  "queued",
  "downloading",
  "validating",
  "importing",
  "seeding",
];
const OPEN_ISSUE_STATES = ["open", "triaged", "in_progress"];

function collectorStatus(
  collector: PlaybackCollector | null,
): PlaybackCollectorStatus {
  if (collector === null)
    return {
      active: false,
      collectionStartedAt: null,
      observedAt: null,
      gap: "stale",
      heldUntil: null,
      rejectedAt: null,
      rejectedSessions: 0,
      version: 0,
    };
  const now = new Date();
  return {
    active: collector.collectionStartedAt !== null,
    collectionStartedAt: collector.collectionStartedAt?.toISOString() ?? null,
    observedAt: collector.observedAt?.toISOString() ?? null,
    gap: playbackCollectionGap(collector, now),
    heldUntil: playbackHoldUntil(collector, now)?.toISOString() ?? null,
    rejectedAt: collector.rejectedAt?.toISOString() ?? null,
    rejectedSessions: collector.rejectedSessions,
    version: collector.version,
  };
}

export async function readStaleLibraryRules(
  db: Database,
): Promise<StaleLibraryRulesView> {
  const latest = await db.applicationEvent.findFirst({
    where: { kind: RETENTION_POLICY_EVENT_KIND },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  if (latest === null) {
    return StaleLibraryRulesViewSchema.parse({
      ...DEFAULT_STALE_LIBRARY_RULES,
      updatedAt: null,
    });
  }
  const parsed = UpdateStaleLibraryRulesSchema.safeParse(latest.payload);
  return StaleLibraryRulesViewSchema.parse({
    ...(parsed.success ? parsed.data : DEFAULT_STALE_LIBRARY_RULES),
    gracePeriodDays: DEFAULT_STALE_LIBRARY_RULES.gracePeriodDays,
    quarantineDays: DEFAULT_STALE_LIBRARY_RULES.quarantineDays,
    updatedAt: latest.createdAt.toISOString(),
  });
}

export async function updateStaleLibraryRules(
  db: Database,
  actor: MediaActor,
  raw: UpdateStaleLibraryRules,
): Promise<StaleLibraryRulesView> {
  requireOwner(actor);
  const input = UpdateStaleLibraryRulesSchema.parse(raw);
  const event = await db.applicationEvent.create({
    data: {
      actorId: actor.id,
      kind: RETENTION_POLICY_EVENT_KIND,
      payload: input,
    },
  });
  return StaleLibraryRulesViewSchema.parse({
    ...input,
    gracePeriodDays: DEFAULT_STALE_LIBRARY_RULES.gracePeriodDays,
    quarantineDays: DEFAULT_STALE_LIBRARY_RULES.quarantineDays,
    updatedAt: event.createdAt.toISOString(),
  });
}

export type SystemAdministration = {
  overview: (actor: MediaActor) => Promise<SystemOverview>;
  updateRetentionPolicy: (
    actor: MediaActor,
    input: UpdateStaleLibraryRules,
  ) => Promise<StaleLibraryRulesView>;
};

export function createSystemAdministration(deps: {
  db: Database;
  admin: Pick<PrismaAdminApplication, "runtime">;
  capacityAdmin: CapacityAdministration;
  serverMachineId: string;
}): SystemAdministration {
  return {
    overview: async (actor) => {
      requireOwner(actor);
      const [
        runtime,
        capacity,
        activeDownloadCount,
        openIssueCount,
        collector,
        retentionPolicy,
      ] = await Promise.all([
        deps.admin.runtime(actor),
        deps.capacityAdmin.capacity(actor),
        deps.db.acquisitionAttempt.count({
          where: { state: { in: ACTIVE_DOWNLOAD_STATES } },
        }),
        deps.db.mediaIssue.count({
          where: { state: { in: OPEN_ISSUE_STATES } },
        }),
        deps.db.playbackCollector.findUnique({
          where: { serverMachineId: deps.serverMachineId },
        }),
        readStaleLibraryRules(deps.db),
      ]);
      return SystemOverviewSchema.parse({
        runtime,
        capacity,
        activeDownloadCount,
        openIssueCount,
        playbackCollector: collectorStatus(collector),
        retentionPolicy,
      });
    },

    updateRetentionPolicy: (actor, input) =>
      updateStaleLibraryRules(deps.db, actor, input),
  };
}
