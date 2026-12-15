import { beforeAll, afterAll } from "vitest";
import { Hono } from "hono";
import { z } from "zod";
import { startMediaTestPostgres } from "#testing/postgres.ts";
import { grantTestLease } from "#testing/authority.ts";
import type { MediaActor } from "#application/auth.ts";
import { MediaError } from "#application/errors.ts";
import { registerRecoveryRoutes } from "#server/recovery-routes.ts";
import type { Database } from "#infrastructure/database.ts";
import { PrismaRecovery } from "./service.ts";
import { lockDefaultScopes } from "#infrastructure/editions/locks.ts";
import { defaultScope } from "#shared/editions/scope.ts";
import { targetWhere } from "#infrastructure/editions/targets.ts";

export function createRecoveryMemberApp(
  service: PrismaRecovery,
  actor: MediaActor,
) {
  const app = new Hono<{
    Variables: { actor: MediaActor; requestId: string };
  }>();
  app.onError((error, c) =>
    c.json(
      { error: error.message },
      error instanceof MediaError ? error.status : 500,
    ),
  );
  app.use("*", async (c, next) => {
    c.set("actor", actor);
    c.set("requestId", "fixture");
    await next();
  });
  registerRecoveryRoutes(app, service);
  return app;
}

export async function createRootAndOutsideCoverage(
  f: {
    db: Database;
    member: MediaActor;
    media: { id: string };
    claim: { id: string };
  },
  options: {
    seriesId: string;
    outsideId: string;
    includeFutureEpisodes?: boolean;
    includeSpecials?: boolean;
  },
) {
  const root = await f.db.mediaRequest.create({
    data: {
      userId: f.member.id,
      mediaId: options.seriesId,
      ...(options.includeFutureEpisodes === undefined
        ? {}
        : { includeFutureEpisodes: options.includeFutureEpisodes }),
      ...(options.includeSpecials === undefined
        ? {}
        : { includeSpecials: options.includeSpecials }),
      coverageCompletedAt: new Date(),
    },
  });
  const outsideClaim = await f.db.mediaRequest.create({
    data: { userId: f.member.id, mediaId: options.outsideId, direct: false },
  });
  await f.db.requestCoverage.createMany({
    data: [
      {
        rootRequestId: root.id,
        requestId: f.claim.id,
        mediaId: f.media.id,
        sourceVersion: root.version,
      },
      {
        rootRequestId: root.id,
        requestId: outsideClaim.id,
        mediaId: options.outsideId,
        sourceVersion: root.version,
      },
    ],
  });
  return { root, outsideClaim };
}

export function recoveryHarness() {
  let cluster: Awaited<ReturnType<typeof startMediaTestPostgres>>;
  let owner: MediaActor;
  let member: MediaActor;
  beforeAll(async () => {
    cluster = await startMediaTestPostgres();
    owner = await cluster.database.mediaUser.create({
      data: { plexAccountId: "100", displayName: "Owner", role: "owner" },
    });
    member = await cluster.database.mediaUser.create({
      data: { plexAccountId: "200", displayName: "Member", role: "member" },
    });
  }, 60_000);
  afterAll(async () => {
    await cluster.close();
  });
  async function fixture(
    options: { kind?: "movie" | "episode"; nestedSeason?: boolean } = {},
  ) {
    const db = cluster.database;
    await grantTestLease(db, 3);
    await db.mediaRuntimeState.update({
      where: { id: "singleton" },
      data: {
        mode: "active",
        ownershipConfirmed: true,
        recoveryEpoch: 3,
        version: 7,
      },
    });
    for (const user of [owner, member]) {
      await db.mediaUser.update({
        where: { id: user.id },
        data: { restricted: false, role: user.role },
      });
      const permission = {
        kind: "account",
        homeUserId: null,
        serverMachineId: "fixture",
        permittedSectionIds: ["1", "2"],
        permittedMediaKinds: ["movie", "series"],
        plexRestricted: false,
        verifiedAt: new Date(),
      };
      await db.plexIdentityMapping.upsert({
        where: { userId: user.id },
        create: { userId: user.id, ...permission },
        update: permission,
      });
    }
    const series =
      options.kind === "episode"
        ? await db.mediaItem.create({
            data: { kind: "series", title: "Restored series" },
          })
        : null;
    const season =
      series !== null && options.nestedSeason === true
        ? await db.mediaItem.create({
            data: {
              kind: "season",
              title: "Season one",
              parentId: series.id,
              seasonNumber: 1,
            },
          })
        : null;
    const media = await db.mediaItem.create({
      data: {
        kind: options.kind ?? "movie",
        title: "Restored film",
        parentId: season?.id ?? series?.id ?? null,
        ...(series === null ? {} : { seasonNumber: 1, episodeNumber: 1 }),
        externalIds: { plexSectionId: series === null ? "1" : "2" },
        availability: "available",
      },
    });
    const rootId = await db.$transaction(async (tx) => {
      const targets = await lockDefaultScopes(tx, [defaultScope(media.id)], {
        createMissing: true,
      });
      const root = targets[0]?.target.editionRootId;
      if (root === undefined || root === null)
        throw new Error("Recovery fixture requires proven lineage");
      await tx.mediaIntent.update({
        where: targetWhere(defaultScope(media.id)),
        data: {
          automationEpoch: 3,
          generation: 4,
          desiredPresence: true,
          monitoring: true,
        },
      });
      await tx.recoveryHold.create({
        data: {
          mediaId: media.id,
          recoveryEpoch: 3,
          reason: "recovery_request_history_unconfirmed",
        },
      });
      return root;
    });
    const claim = await db.mediaRequest.create({
      data: { userId: member.id, mediaId: media.id },
    });
    const asset = await db.libraryAsset.create({
      data: {
        path: `/fixture/${media.id}.mkv`,
        editionRootId: rootId,
        sizeBytes: 100,
        checksum: "a".repeat(64),
        owned: true,
        ownershipEpoch: 3,
        state: "published",
        properties: {},
        coverage: { create: { mediaId: media.id, current: true } },
      },
    });
    const service = new PrismaRecovery(db, "fixture");
    async function prepare() {
      const result = await service.prepare(owner, crypto.randomUUID(), {
        mediaIds: [media.id],
      });
      return service.detail(owner, z.uuid().parse(result.recoveryReviewId));
    }
    async function responses(id: string) {
      const review = await service.detail(owner, id);
      for (const user of [owner, member])
        await service.respond(user, crypto.randomUUID(), id, {
          scopeHash: review.scopeHash,
          acknowledgePending: true,
          declarations: review.scope.media.map((item) => ({
            mediaId: item.id,
            intent: "request",
          })),
        });
      return service.detail(owner, id);
    }
    return {
      db,
      owner,
      member,
      media,
      series,
      season,
      asset,
      claim,
      service,
      prepare,
      responses,
    };
  }
  return { fixture };
}

export function releaseInput(review: {
  scopeHash: string;
  responseHash: string | null;
  version: number;
}) {
  return {
    expectedVersion: review.version,
    scopeHash: review.scopeHash,
    responseHash: z.string().parse(review.responseHash),
    confirmHouseholdBaseline: true as const,
    confirmExistingPins: true as const,
    acknowledgeMissingHistory: true as const,
  };
}
