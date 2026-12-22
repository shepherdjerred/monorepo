/** Extended-only: real publication, native requester observations and personal commands. */
import { expect } from "vitest";
import { z } from "zod";
import type { automationTestHarness } from "#testing/automation.ts";
import type { Database } from "#infrastructure/database.ts";
import { mappedPublicationFixture } from "#automation/publication-proof/test-fixture.ts";
import { sharedTvFileFixture } from "#testing/shared-tv-fixture.ts";
import { prepareBoundRetention } from "#automation/retention/lifecycle.test-fixture.ts";
import { preparePhysicalPublication } from "#testing/plex-binding-fixture.ts";
import { upsertPlexBinding } from "#infrastructure/plex-binding/store.ts";
import { seedFixtureReleasedEpisodes } from "#testing/retention-interest.ts";
import { PrismaMediaCommands } from "#infrastructure/commands.ts";
import { RequestInterestCommands } from "#infrastructure/request-interest/commands.ts";
import { createCoverageActivities } from "#automation/reconciliation/coverage.ts";
import { nativeInterestFacts } from "#infrastructure/request-interest/facts.ts";
import { reconcileRequestInterests } from "#infrastructure/request-interest/reconcile.ts";
import { queryFixtureDatabase } from "#testing/query-client.ts";
import { PrismaAuthStore } from "#infrastructure/auth-store.ts";

const DAY = 86_400_000;
export async function completionFixture(
  harness: ReturnType<typeof automationTestHarness>,
  tv = false,
  originalLanguage = "en",
  initiallyComplete = true,
) {
  const db = harness.database();
  // Declare the separate configured owner before any physical/viewer proof.
  // The real login producer grants no extra library access or requester claims.
  const auth = new PrismaAuthStore(db);
  const now = new Date();
  const ownerAccountId = "710099000001";
  const loginId = crypto.randomUUID();
  const expiresAt = new Date(now.getTime() + 60_000);
  await auth.saveLogin({
    id: loginId,
    pinId: 1,
    pinCode: "synthetic-completion-owner",
    browserHash: "synthetic-completion-owner",
    expiresAt,
    encryptedDevice: "synthetic-unused-device",
  });
  const owner = await auth.completeLogin({
    loginId,
    now,
    accountId: ownerAccountId,
    ownerAccountId,
    displayName: "Synthetic completion owner",
    encryptedCredential: harness
      .context()
      .cipher.encrypt(
        JSON.stringify({ token: "synthetic-completion-owner-token" }),
        `plex:${ownerAccountId}`,
      ),
    access: {
      accountId: ownerAccountId,
      serverMachineId: "fixture-server",
      permittedSectionIds: [],
      permittedMediaKinds: [],
      plexRestricted: false,
    },
    sessionId: crypto.randomUUID(),
    csrfHash: "synthetic-completion-owner",
    expiresAt,
  });
  const plexAccountId = String(
    1 + z.int().parse(crypto.getRandomValues(new Uint32Array(1))[0]),
  );
  const mapped: typeof mappedPublicationFixture = (database, episode) =>
    mappedPublicationFixture(database, episode, { plexAccountId });
  const files = tv ? await sharedTvFileFixture(db, mapped) : await mapped(db);
  await db.mediaItem.update({
    where: { id: files.media.id },
    data: { originalLanguage },
  });
  if (tv) {
    await seedFixtureReleasedEpisodes(db, files.user.id);
    await db.mediaItem.update({
      where: { id: z.uuid().parse(files.media.parentId) },
      data: {
        originalLanguage: "en",
        catalogState: "ready",
        catalogCompletedAt: new Date(),
        seriesStatus: "ended",
        seriesStatusObservedAt: new Date(),
      },
    });
  }
  const f = await prepareBoundRetention(
    files,
    await preparePhysicalPublication(files),
    harness.context(),
  );
  let requestId = files.request.id;
  const rootId = tv ? z.uuid().parse(files.media.parentId) : files.media.id;
  const commands = new PrismaMediaCommands(db, {
    keepDays: 30,
    serverMachineId: "fixture-server",
  });
  if (tv) {
    const priorDefault = await db.qualityProfileDefault.findUnique({
      where: { kind: "series" },
    });
    await commands.setProfileDefault(owner, crypto.randomUUID(), "series", {
      expectedVersion: priorDefault?.version ?? 0,
      profileId: files.profile.id,
    });
    const created = await commands.createRequest(
      files.user,
      crypto.randomUUID(),
      {
        mediaId: rootId,
        subtitleLanguages: [],
        includeSpecials: false,
        includeFutureEpisodes: true,
        keepingPolicy: "temporary",
      },
    );
    requestId = z.uuid().parse(created.requestId);
    const root = await db.mediaRequest.findUniqueOrThrow({
      where: { id: requestId },
    });
    await createCoverageActivities({ db }).expandMediaRequest({
      requestId,
      requestVersion: root.version,
      cursor: null,
      operationId: z.uuid().parse(created.operationId),
    });
  }
  const read = () =>
    db.mediaRequest.findUniqueOrThrow({ where: { id: requestId } });
  const sweep = async (database: Database = db) => {
    const previous = await db.mediaRequest.findFirst({
      where: { id: { lt: requestId } },
      orderBy: { id: "desc" },
      select: { id: true },
    });
    return reconcileRequestInterests(database, {
      cursor: previous?.id ?? null,
    });
  };
  if (tv) {
    if (!initiallyComplete) markIncompleteTv(f);
    await f.observe(true);
    await sweep();
  }
  expect(await read()).toMatchObject(
    initiallyComplete
      ? {
          interestState: "finished",
          interestReleaseReason: tv ? "series_finished" : "watched",
        }
      : { interestState: "following", interestReleaseReason: null },
  );
  const facts = async () =>
    db.$transaction(async (tx) =>
      nativeInterestFacts(tx, await read(), new Date()),
    );
  const observe = async (
    count: number,
    selected: readonly string[] = f.published.entry.mediaIds,
  ) => {
    for (const mediaId of selected) {
      const item = f.items.get(mediaId);
      if (item === undefined)
        throw new Error("Exact physical fixture item missing");
      f.state.viewCountOverrides.set(item.ratingKey, count);
    }
    await f.observe(count > 0);
  };
  const continued = async (daysAgo = 0) => {
    const request = await read();
    const renewalAt = new Date(Date.now() - daysAgo * DAY);
    const database =
      daysAgo === 0
        ? db
        : queryFixtureDatabase(db, {
            query: {
              mediaRequest: {
                async update({ args, query }) {
                  // Only this original personal-command policy-clock write is historical.
                  if (
                    args.where.id === requestId &&
                    args.data.completionRequiredAfter instanceof Date
                  ) {
                    args.data.completionRequiredAfter = renewalAt;
                    args.data.interestRenewedAt = renewalAt;
                  }
                  return query(args);
                },
              },
            },
          });
    await new RequestInterestCommands(database, { keepDays: 30 }).execute(
      files.user,
      crypto.randomUUID(),
      {
        schemaVersion: 1,
        requestId,
        expectedVersion: request.version,
        expectedInterestRevision: request.interestRevision,
        action: "continue",
      },
    );
    return read();
  };
  const refreshBinding = (changedPointer = false) =>
    refreshFixtureBindings(db, f, tv, changedPointer);
  const requestAgain = async () => {
    const created = await commands.createRequest(
      files.user,
      crypto.randomUUID(),
      {
        mediaId: rootId,
        subtitleLanguages: [],
        includeSpecials: false,
        keepingPolicy: "temporary",
      },
    );
    if (tv) {
      const root = await read();
      await createCoverageActivities({ db }).expandMediaRequest({
        requestId: root.id,
        requestVersion: root.version,
        cursor: null,
        operationId: z.uuid().parse(created.operationId),
      });
    }
    return created;
  };
  return {
    ...f,
    db,
    files,
    owner,
    rootId,
    requestId,
    commands,
    read,
    sweep,
    facts,
    observe,
    continued,
    refreshBinding,
    requestAgain,
    unknown: () => f.observe(null),
  };
}

function markIncompleteTv(
  f: Awaited<ReturnType<typeof prepareBoundRetention>>,
) {
  const incompleteId = f.published.entry.mediaIds.at(-1);
  if (incompleteId === undefined)
    throw new Error("Partial native TV fixture omitted its last episode");
  const item = f.items.get(incompleteId);
  if (item === undefined)
    throw new Error("Partial native TV fixture omitted its last item");
  f.state.viewCountOverrides.set(item.ratingKey, 0);
}

/** Plex reindexing changes only the synthetic HTTP pointer, never physical bytes or DB proof. */
function reindexCompletionItems(
  f: Awaited<ReturnType<typeof prepareBoundRetention>>,
) {
  for (const mediaId of f.published.entry.mediaIds) {
    const previous = f.items.get(mediaId);
    if (previous === undefined)
      throw new Error("Native reindex omitted its physical item");
    const ratingKey = String(
      z.coerce.number().int().positive().parse(previous.ratingKey) +
        1_000_000_000,
    );
    if (f.metadata.has(ratingKey))
      throw new Error("Synthetic reindex pointer already exists");
    const current = { ...previous, ratingKey };
    f.items.set(mediaId, current);
    f.metadata.delete(previous.ratingKey);
    f.metadata.set(ratingKey, current);
  }
}

async function refreshFixtureBindings(
  db: Database,
  f: Awaited<ReturnType<typeof prepareBoundRetention>>,
  tv: boolean,
  changedPointer: boolean,
) {
  const physical = await db.libraryAsset.findUniqueOrThrow({
    where: { id: f.asset.id },
  });
  if (changedPointer) reindexCompletionItems(f);
  for (const mediaId of f.published.entry.mediaIds) {
    const item = f.items.get(mediaId);
    if (item === undefined)
      throw new Error("Fixture item missing during refreshBinding");
    const part = item.Media?.[0]?.Part[0];
    await upsertPlexBinding(db, {
      mediaId,
      assetId: f.asset.id,
      serverMachineId: "fixture-server",
      sectionKey: tv ? "2" : "1",
      ratingKey: item.ratingKey,
      partKey: part === undefined ? null : String(part.id),
      filePath: f.asset.path,
    });
  }
  expect(
    await db.libraryAsset.findUniqueOrThrow({ where: { id: f.asset.id } }),
  ).toEqual(physical);
}
