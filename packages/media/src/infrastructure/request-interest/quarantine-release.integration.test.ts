import { afterEach, expect, test } from "vitest";
import { access, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { automationTestHarness } from "#testing/automation.ts";
import { mappedPublicationFixture } from "#automation/publication-proof/test-fixture.ts";
import { sharedTvFileFixture } from "#testing/shared-tv-fixture.ts";
import { seedFixtureReleasedEpisodes } from "#testing/retention-interest.ts";
import {
  elapsedQuarantineClient,
  preparePhysicalPublication,
} from "#testing/plex-binding-fixture.ts";
import {
  prepareBoundRetention,
  defaultRetentionInterestSnapshot,
} from "#automation/retention/lifecycle.test-fixture.ts";
import { createMediaFileActivities } from "#automation/files/activities.ts";
import { RemovalPlanSchema } from "#automation/files/types.ts";
import { RequestInterestCommands } from "./commands.ts";
import { MediaRequestCommands } from "#infrastructure/request-commands.ts";
import { householdRetentionState } from "./protection.ts";
import { PrismaPlaybackCollector } from "#infrastructure/playback/collector.ts";
import type { InitialInterestScenario } from "./quarantine-release-test-fixture.ts";

const h = automationTestHarness();
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

async function retained(
  scenario: InitialInterestScenario | "watched",
  shared = false,
) {
  const db = h.database();
  const files = shared
    ? await sharedTvFileFixture(db, mappedPublicationFixture)
    : await mappedPublicationFixture(db);
  closers.push(() => rm(files.directory, { recursive: true, force: true }));
  if (shared) await seedFixtureReleasedEpisodes(db, files.user.id);
  const f = await prepareBoundRetention(
    files,
    await preparePhysicalPublication(files),
    h.context(),
    scenario === "watched" ? undefined : scenario,
  );
  return { db, files, f };
}

async function ordinary(...input: Parameters<typeof retained>) {
  const { db, files, f } = await retained(...input);
  const timing = await elapsedQuarantineClient(db, {
    ...f.retention.input,
    mediaIds: f.published.entry.mediaIds,
  });
  files.context.db = timing.db;
  expect(await f.quarantine()).toEqual({ status: "quarantined" });
  await timing.assertCommitted();
  files.context.db = db;
  const decision = await db.retentionDecision.findUniqueOrThrow({
    where: { id: f.retention.input.decisionId },
  });
  if (decision.quarantinedAt === null || decision.purgeAfter === null)
    throw new Error("Actual quarantine omitted its original deadline");
  expect(decision.purgeAfter.getTime() - decision.quarantinedAt.getTime()).toBe(
    7 * 86_400_000,
  );
  const entry = RemovalPlanSchema.parse(decision.manifest).assets[0];
  if (entry === undefined)
    throw new Error("Actual quarantine omitted its physical manifest");
  const location = path.join(
    files.context.roots[entry.libraryKind].control,
    "quarantine",
    entry.quarantineId,
  );
  return { ...f, originalDecision: decision, location };
}

async function assertStableFalse(f: Awaited<ReturnType<typeof ordinary>>) {
  const db = h.database();
  const ids = f.published.entry.mediaIds;
  const interests = await defaultRetentionInterestSnapshot(db, ids);
  const restores = await db.operation.findMany({
    where: {
      kind: {
        in: [
          "restore_media",
          "restore_native_quarantine",
          "restore_movie_edition_v4",
        ],
      },
      targetId: { in: ids },
    },
    orderBy: { id: "asc" },
  });
  for (let read = 0; read < 2; read++)
    expect(await f.observe(false)).toEqual(
      ids.map(() => ({ complete: true, reason: null })),
    );
  expect(await defaultRetentionInterestSnapshot(db, ids)).toEqual(interests);
  expect(
    await db.operation.findMany({
      where: {
        kind: {
          in: [
            "restore_media",
            "restore_native_quarantine",
            "restore_movie_edition_v4",
          ],
        },
        targetId: { in: ids },
      },
      orderBy: { id: "asc" },
    }),
  ).toEqual(restores);
  expect(
    await db.retentionDecision.findUniqueOrThrow({
      where: { id: f.originalDecision.id },
    }),
  ).toMatchObject({
    state: "quarantined",
    quarantinedAt: f.originalDecision.quarantinedAt,
    purgeAfter: f.originalDecision.purgeAfter,
  });
  expect(await readFile(f.location, "utf8")).toBe(f.published.content);
  expect(await f.refresh()).toMatchObject({
    status: "purge",
    decisionId: f.originalDecision.id,
  });
}

test.each([
  "lost_interest",
  "finished_manually",
  "dropped_manually",
  "owner_temporary",
  "watched",
] as const)(
  "ordinary %s false remains observational and permits physical purge at the original seven-day deadline",
  async (scenario) => {
    const f = await ordinary(scenario);
    await assertStableFalse(f);
    expect(
      await createMediaFileActivities(f.files.context).purgeMediaFiles(
        f.retention.input,
      ),
    ).toEqual({ status: "purged" });
    await expect(access(f.location)).rejects.toMatchObject({ code: "ENOENT" });
    expect(
      await h.database().retentionDecision.findUniqueOrThrow({
        where: { id: f.originalDecision.id },
      }),
    ).toMatchObject({
      state: "purged",
      quarantinedAt: f.originalDecision.quarantinedAt,
      purgeAfter: f.originalDecision.purgeAfter,
    });
    if (scenario === "owner_temporary")
      expect(
        await h.database().mediaRequest.count({
          where: {
            mediaId: f.files.media.id,
            active: true,
            direct: true,
            excluded: false,
          },
        }),
      ).toBe(0);
  },
  60_000,
);

test("a title past its grace period stays for seven days after a playback outage ends", async () => {
  const { db, f } = await retained("lost_interest");
  const serverMachineId = f.files.context.serverMachineId;
  if (serverMachineId === undefined)
    throw new Error("Playback fixture requires its Plex server");
  const where = { serverMachineId };
  await db.playbackCollector.update({
    where,
    data: { observedAt: new Date(Date.now() - 90 * 60_000) },
  });
  await new PrismaPlaybackCollector(
    db,
    { sessions: () => Promise.resolve([]) },
    serverMachineId,
  ).reconcile();
  const { resumedAt } = await db.playbackCollector.findUniqueOrThrow({ where });
  if (resumedAt === null) throw new Error("The outage left no evidence");
  const held = {
    status: "protected",
    reason: "playback_collection_incomplete",
  };
  expect(await f.refresh()).toMatchObject(held);
  expect(await f.quarantine()).toMatchObject({ status: "protected" });

  const endsIn = async (ms: number) =>
    db.playbackCollector.update({
      where,
      data: { resumedAt: new Date(Date.now() - 7 * 86_400_000 + ms) },
    });
  await endsIn(60_000);
  expect(await f.refresh()).toMatchObject(held);
  await endsIn(-1);
  expect(await f.refresh()).toMatchObject({ status: "quarantine" });
  expect(await f.quarantine()).toEqual({ status: "quarantined" });
}, 60_000);

test.each(["following", "keep"] as const)(
  "a %s on the other leaf protects the whole actual shared-file cohort from purge",
  async (mode) => {
    const f = await ordinary("lost_interest", true);
    await assertStableFalse(f);
    const db = h.database();
    const sibling = f.published.entry.mediaIds.find(
      (id) => id !== f.files.media.id,
    );
    if (sibling === undefined)
      throw new Error("Shared fixture requires another physical leaf");
    if (mode === "keep") {
      const owner = await db.mediaUser.findFirstOrThrow({
        where: { role: "owner", restricted: false },
      });
      const media = await db.mediaItem.findUniqueOrThrow({
        where: { id: sibling },
      });
      const target = await db.mediaIntent.findUniqueOrThrow({
        where: { mediaId_edition: { mediaId: sibling, edition: "default" } },
      });
      await new RequestInterestCommands(db, { keepDays: 30 }).libraryPolicy(
        owner,
        crypto.randomUUID(),
        {
          schemaVersion: 1,
          mediaId: sibling,
          edition: "default",
          expectedMediaVersion: media.version,
          expectedTargetVersion: target.version,
          keepingPolicy: "keep",
        },
      );
    } else {
      const user = await db.mediaUser.create({
        data: {
          plexAccountId: crypto.randomUUID(),
          displayName: "Interested shared-file viewer",
        },
      });
      const mapping = await db.plexIdentityMapping.findUniqueOrThrow({
        where: { userId: f.files.user.id },
      });
      await db.plexIdentityMapping.create({
        data: {
          ...mapping,
          userId: user.id,
          serverAccountId: user.plexAccountId,
          homeUserId: null,
        },
      });
      await new MediaRequestCommands(db, {
        keepDays: 30,
        serverMachineId: mapping.serverMachineId,
      }).createRequest(user, crypto.randomUUID(), {
        mediaId: sibling,
        keepingPolicy: "temporary",
        subtitleLanguages: [],
        includeSpecials: false,
      });
    }
    expect(
      await db.$transaction((tx) => householdRetentionState(tx, sibling)),
    ).toMatchObject({
      reason:
        mode === "keep"
          ? "library_kept_indefinitely"
          : "requester_still_following",
    });
    expect(
      await createMediaFileActivities(f.files.context).purgeMediaFiles(
        f.retention.input,
      ),
    ).toMatchObject({ status: "protected" });
    expect(await readFile(f.location, "utf8")).toBe(f.published.content);
    expect(
      await db.libraryAsset.findUniqueOrThrow({ where: { id: f.asset.id } }),
    ).toMatchObject({ state: "quarantined" });
  },
  60_000,
);
