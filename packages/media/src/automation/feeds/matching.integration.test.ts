import { expect, test } from "vitest";
import { z } from "zod";
import { automationTestHarness } from "#testing/automation.ts";
import { KnabenProvider } from "#integrations/providers.ts";
import { createAcquisitionActivities } from "#automation/acquisition.ts";
import { PrismaMediaApplication } from "#infrastructure/media-service.ts";
import { sweepFeeds } from "#automation/reconciliation/feeds.ts";
import { matchProviderFeedSourceV1 } from "./matching.ts";
import {
  FeedSourceV1Schema,
  MatchFeedSourceV1Schema,
} from "#shared/feeds/contract.ts";

const h = automationTestHarness();

async function captured(title: string) {
  const context = h.context();
  const release = crypto.randomUUID();
  const native = new KnabenProvider((url) => {
    expect(url.pathname).toBe("/v2/browse");
    return Promise.resolve(
      Response.json({
        hits: [
          {
            id: release,
            title,
            bytes: 1000,
            hash: "a".repeat(40),
            seeders: 2,
            details: "https://knaben.org/fixture",
            magnetUrl: null,
          },
        ],
      }),
    );
  });
  context.providers = {
    withProvider: (id, work) => {
      expect(id).toBe("knaben");
      return work(native);
    },
  };
  const sweepId = crypto.randomUUID();
  expect(await sweepFeeds(context, null, sweepId)).toEqual({
    processed: 1,
    nextCursor: "knaben",
  });
  const events = await context.db.applicationEvent.findMany({
    where: { kind: "provider_feed_source_v1" },
  });
  const source = events.find(
    (event) =>
      FeedSourceV1Schema.parse(event.payload).providerReleaseId === release,
  );
  if (source === undefined)
    throw new Error("Actual native feed observation missing");
  const operation = await context.db.operation.findUniqueOrThrow({
    where: { idempotencyKey: `match-feed-source-v1:${source.id}` },
  });
  const input = MatchFeedSourceV1Schema.parse(
    z.object(MatchFeedSourceV1Schema.shape).parse(operation.payload),
  );
  return { context, input, source, release };
}

test.each(["movie", "episode"] as const)(
  "native feed captures, matches and reserves an actual %s request through the existing acquisition guards",
  async (kind) => {
    const f = await h.fixture("123", { kind });
    if (f.series !== null)
      await h
        .database()
        .mediaItem.update({ where: { id: f.series.id }, data: { year: 2020 } });
    const title =
      kind === "movie"
        ? "Example.2020.WEB-DL.1080p"
        : "Example.Series.2020.S01E01.WEB-DL.1080p";
    const feed = await captured(title);
    expect(
      await matchProviderFeedSourceV1(feed.context, feed.input),
    ).toMatchObject({ status: "processed", nextCursor: null });
    const release = await h.database().releaseCandidate.findUniqueOrThrow({
      where: {
        providerId_providerReleaseId: {
          providerId: "knaben",
          providerReleaseId: feed.release,
        },
      },
    });
    expect(release.mediaIds).toContain(f.media.id);
    const operation = await h.database().operation.findFirstOrThrow({
      where: {
        kind: "reconcile_media",
        targetId: f.media.id,
        payload: { path: ["releaseId"], equals: release.id },
      },
    });
    const target = await h.database().mediaIntent.findUniqueOrThrow({
      where: { mediaId_edition: { mediaId: f.media.id, edition: "default" } },
    });
    const reconciled = await createAcquisitionActivities(
      feed.context,
    ).reconcileMediaIntent({
      operationId: operation.id,
      mediaId: f.media.id,
      generation: target.generation,
    });
    expect(reconciled).toMatchObject({ status: "acquire", reason: null });
    const attempt = await h.database().acquisitionAttempt.findUniqueOrThrow({
      where: { id: z.uuid().parse(reconciled.attemptId) },
    });
    expect(attempt).toMatchObject({
      releaseId: release.id,
      state: "reserved",
      edition: "default",
    });
    expect(await h.database().torrent.count()).toBe(0);
    expect(await h.database().libraryAsset.count()).toBe(0);
    feed.context.permittedSections = () =>
      Promise.reject(
        new Error("Completed matching must precede current configuration"),
      );
    expect(await matchProviderFeedSourceV1(feed.context, feed.input)).toEqual({
      status: "processed",
      processed: 0,
      nextCursor: null,
    });
  },
);

test("an unrelated monitored title cannot poison the retained candidate before its correct target is examined", async () => {
  const unrelated = await h.fixture();
  await h.database().mediaItem.update({
    where: { id: unrelated.media.id },
    data: { title: "Different work" },
  });
  const wanted = await h.fixture();
  await h.database().mediaItem.update({
    where: { id: wanted.media.id },
    data: { title: "Wanted Film" },
  });
  const feed = await captured("Wanted.Film.2020.WEB-DL.1080p");
  await matchProviderFeedSourceV1(feed.context, feed.input);
  const release = await h.database().releaseCandidate.findUniqueOrThrow({
    where: {
      providerId_providerReleaseId: {
        providerId: "knaben",
        providerReleaseId: feed.release,
      },
    },
  });
  expect(release.mediaIds).toEqual([wanted.media.id]);
  expect(
    await h.database().operation.count({
      where: {
        targetId: unrelated.media.id,
        kind: "reconcile_media",
        payload: { path: ["releaseId"], equals: release.id },
      },
    }),
  ).toBe(0);
});

test("ownership loss pauses matching without advancing its checkpoint or granting acquisition", async () => {
  await h.fixture();
  const feed = await captured("Example.2020.WEB-DL.1080p");
  await h.database().mediaRuntimeState.update({
    where: { id: "singleton" },
    data: { mode: "paused" },
  });
  expect(await matchProviderFeedSourceV1(feed.context, feed.input)).toEqual({
    status: "paused",
    processed: 0,
    nextCursor: null,
  });
  const operation = await h
    .database()
    .operation.findUniqueOrThrow({ where: { id: feed.input.operationId } });
  expect(operation.result).toBeNull();
});

test("actual cancellation before matching removes that scope's acquisition authority", async () => {
  const f = await h.fixture();
  const feed = await captured("Example.2020.WEB-DL.1080p");
  const db = h.database();
  const request = await db.mediaRequest.findFirstOrThrow({
    where: { userId: f.user.id, mediaId: f.media.id, edition: "default" },
  });
  await new PrismaMediaApplication(db, {
    keepDays: 7,
    serverMachineId: "fixture-server",
    movieSectionId: "1",
  }).cancelRequest(f.user, crypto.randomUUID(), request.id, request.version);
  await matchProviderFeedSourceV1(feed.context, feed.input);
  expect(
    await countFeedAcquireOperations(f.media.id, feed.input.sourceId),
  ).toBe(0);
});

async function countFeedAcquireOperations(mediaId: string, sourceId: string) {
  return h.database().operation.count({
    where: {
      targetId: mediaId,
      idempotencyKey: { startsWith: `feed-acquire-v1:${sourceId}:` },
    },
  });
}

test("a known future episode does not acquire from a current recent listing", async () => {
  const f = await h.fixture("123", { kind: "episode" });
  if (f.series === null) throw new Error("Actual episode series missing");
  await h.database().mediaItem.update({
    where: { id: f.series.id },
    data: { title: "Future Series", year: 2020 },
  });
  await h.database().mediaItem.update({
    where: { id: f.media.id },
    data: { airDate: new Date(Date.now() + 86_400_000) },
  });
  const feed = await captured("Future.Series.2020.S01E01.WEB-DL.1080p");
  await matchProviderFeedSourceV1(feed.context, feed.input);
  expect(
    await countFeedAcquireOperations(f.media.id, feed.input.sourceId),
  ).toBe(0);
});

test("feed quality guards reject unacceptable quality for a requested movie", async () => {
  const f = await h.fixture();
  const feed = await captured("Example.2020.WEB-DL.720p");
  await matchProviderFeedSourceV1(feed.context, feed.input);
  expect(
    await countFeedAcquireOperations(f.media.id, feed.input.sourceId),
  ).toBe(0);
});

test("matching pages remain bounded, resume their committed cursor and retain immutable completion", async () => {
  for (let index = 0; index < 26; index++) await h.fixture();
  const feed = await captured("Unrelated.Paging.Source.2020.WEB-DL.1080p");
  const first = await matchProviderFeedSourceV1(feed.context, feed.input);
  expect(first).toMatchObject({ status: "processed", processed: 25 });
  expect(first.nextCursor).not.toBeNull();
  let cursor = first.nextCursor;
  for (let page = 0; cursor !== null && page < 20; page++) {
    const next = await matchProviderFeedSourceV1(feed.context, {
      ...feed.input,
      cursor,
    });
    expect(next.processed).toBeLessThanOrEqual(25);
    cursor = next.nextCursor;
  }
  expect(cursor).toBeNull();
  expect(await matchProviderFeedSourceV1(feed.context, feed.input)).toEqual({
    status: "processed",
    processed: 0,
    nextCursor: null,
  });
});
