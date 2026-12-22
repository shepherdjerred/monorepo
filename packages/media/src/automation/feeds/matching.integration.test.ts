import { expect, test, vi } from "vitest";
import { z } from "zod";
import type { DecisionResult } from "@shepherdjerred/llm-runtime";
import { automationTestHarness } from "#testing/automation.ts";
import { KnabenProvider } from "#integrations/providers.ts";
import { createAcquisitionActivities } from "#automation/acquisition.ts";
import {
  assessDefaultFeedCandidate,
  searchCandidates,
} from "#automation/acquisition-candidates.ts";
import { providerCandidateAdmission } from "#automation/provider-selection.ts";
import {
  VARIANT_DECISION_MODEL,
  type VariantDecisionClient,
} from "#automation/variants/decisions.ts";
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

function variantDecisionStub(matched: boolean) {
  const probability = matched ? 0.92 : 0.08;
  const decide = vi.fn<VariantDecisionClient["decide"]>(() =>
    Promise.resolve({
      model: VARIANT_DECISION_MODEL,
      answers: [{ type: "predicate", name: "candidate_0", probability }],
      answerByName: () => ({
        type: "predicate",
        name: "candidate_0",
        probability,
      }),
      usage: {
        inputTokens: 30,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
        totalTokens: 30,
      },
      catalogCostUsd: 0.0001,
    } satisfies DecisionResult),
  );
  return { decide };
}

test("feed matching evaluates intent variant and makes zero LLM calls when blank", async () => {
  const f = await h.fixture("9901", { kind: "movie" });
  const db = h.database();
  await db.mediaItem.update({
    where: { id: f.media.id },
    data: { title: "Blade Runner", year: 1982, tmdbId: 78_501 },
  });

  const blankClient = variantDecisionStub(false);
  const blankCtx = h.context();
  blankCtx.variantDecisions = blankClient;
  const standardRelease = {
    providerId: "knaben" as const,
    providerReleaseId: `feed-blank-${crypto.randomUUID()}`,
    title: "Blade.Runner.1982.WEB-DL.1080p",
    sizeBytes: 1000,
    seeders: 10,
    infoHash: "b".repeat(40),
    detailsUrl: "https://knaben.org/fixture",
    download: { kind: "magnet" as const, value: "magnet:?xt=urn:btih:bbbb" },
  };
  const acceptedWhenBlank = await assessDefaultFeedCandidate(
    blankCtx,
    f.media.id,
    standardRelease,
  );
  expect(acceptedWhenBlank).not.toBeNull();
  expect(blankClient.decide).toHaveBeenCalledTimes(0);

  await db.mediaIntent.update({
    where: { mediaId_edition: { mediaId: f.media.id, edition: "default" } },
    data: { variant: "Remastered" },
  });
  const rejectClient = variantDecisionStub(false);
  const rejectCtx = h.context();
  rejectCtx.variantDecisions = rejectClient;
  const rejectedFeed = await assessDefaultFeedCandidate(rejectCtx, f.media.id, {
    ...standardRelease,
    providerReleaseId: `feed-mismatch-${crypto.randomUUID()}`,
    title: "Blade.Runner.1982.1080p.WEB-DL.H264",
  });
  expect(rejectedFeed).toBeNull();
  expect(rejectClient.decide).toHaveBeenCalledTimes(1);

  const acceptClient = variantDecisionStub(true);
  const acceptCtx = h.context();
  acceptCtx.variantDecisions = acceptClient;
  const acceptedFeed = await assessDefaultFeedCandidate(acceptCtx, f.media.id, {
    ...standardRelease,
    providerReleaseId: `feed-match-${crypto.randomUUID()}`,
    title: "Blade.Runner.1982.1080p.WEB-DL.REMASTERED.H264",
  });
  expect(acceptedFeed).not.toBeNull();
  expect(acceptClient.decide).toHaveBeenCalledTimes(1);
});

test("progressive episode search marks variant mismatches rejected and makes zero LLM calls when blank", async () => {
  const f = await h.fixture("9902", { kind: "episode" });
  const db = h.database();
  if (f.series === null) throw new Error("Expected episode fixture series");
  await db.mediaItem.update({
    where: { id: f.series.id },
    data: { title: "The Office", year: 2005, tmdbId: 231_902 },
  });
  const progressiveProfile = {
    id: "profile-progressive",
    version: 1,
    qualities: ["WEB-1080p"],
    rejectedCodecs: [],
    requiredAudioLanguages: [],
    minimumBytes: 100,
    maximumBytes: 100_000_000_000,
    tagScores: {},
    cutoffQuality: "WEB-1080p",
    cutoffScore: 100,
    minimumScore: 0,
    managedGuide: {
      schemaVersion: 1 as const,
      preset: "living-room-v1" as const,
      kind: "series" as const,
      variant: "standard-1080p" as const,
      revision: "rev-1",
      contentHash: "0".repeat(64),
      scoreOverrides: {},
    },
  };
  const relId = `prog-ep-${crypto.randomUUID()}`;
  const candidate = {
    providerId: "knaben" as const,
    providerReleaseId: relId,
    title: "The.Office.2005.S01E01.WEB-DL.1080p",
    sizeBytes: 2_000_000_000,
    seeders: 12,
    infoHash: "c".repeat(40),
    detailsUrl: "https://knaben.org/fixture",
    download: { kind: "magnet" as const, value: "magnet:?xt=urn:btih:cccc" },
  };
  const makeContext = (variantClient: VariantDecisionClient) => {
    const ctx = h.context();
    ctx.variantDecisions = variantClient;
    ctx.providers = {
      withProvider: (_id, work) =>
        work({ search: () => Promise.resolve([candidate]) }),
    };
    return ctx;
  };

  // Blank variant: 0 LLM calls and candidate is selected.
  const blankClient = variantDecisionStub(false);
  const blankIds = await searchCandidates(
    makeContext(blankClient),
    f.media.id,
    progressiveProfile,
    { operation: f.input },
  );
  expect(blankIds).toHaveLength(1);
  expect(blankClient.decide).toHaveBeenCalledTimes(0);

  // Set variant on parent series intent; mismatched candidate is rejected with "variant_mismatch".
  await db.mediaIntent.upsert({
    where: { mediaId_edition: { mediaId: f.series.id, edition: "default" } },
    create: {
      mediaId: f.series.id,
      edition: "default",
      variant: "Peacock Superfan",
    },
    update: { variant: "Peacock Superfan" },
  });
  const mismatchClient = variantDecisionStub(false);
  const mismatchIds = await searchCandidates(
    makeContext(mismatchClient),
    f.media.id,
    progressiveProfile,
    {
      operation: {
        ...f.input,
        operationId: crypto.randomUUID(),
      },
    },
  );
  expect(mismatchIds).toEqual([]);
  expect(mismatchClient.decide).toHaveBeenCalledTimes(1);
  const persisted = await db.releaseCandidate.findUniqueOrThrow({
    where: {
      providerId_providerReleaseId: {
        providerId: "knaben",
        providerReleaseId: relId,
      },
    },
  });
  expect(persisted.evaluation).toMatchObject({
    accepted: false,
    reasons: ["variant_mismatch"],
  });
});

test("delayed movie provider recheck queues unified reconcile_media instead of deleted v4 workflow", async () => {
  const f = await h.fixture("9903", { kind: "movie" });
  const db = h.database();
  await db.mediaProvider.update({
    where: { id: "knaben" },
    data: {
      configuration: {
        selection: {
          priority: 1,
          minimumSeeders: 0,
          delaySeconds: 3600,
          bypassAtHighestQuality: false,
        },
      },
    },
  });
  const ctx = h.context();
  const admission = await providerCandidateAdmission(ctx, {
    releaseId: f.release.id,
    mediaId: f.media.id,
    rank: 0,
    profile: {
      id: "profile-delay",
      version: 1,
      qualities: ["WEB-1080p", "Bluray-1080p"],
      rejectedCodecs: [],
      requiredAudioLanguages: [],
      minimumBytes: 100,
      maximumBytes: 100_000_000_000,
      tagScores: {},
      cutoffQuality: "Bluray-1080p",
      cutoffScore: 100,
      minimumScore: 0,
    },
  });
  expect(admission.accepted).toBe(false);
  expect(admission.eligibleAt).not.toBeNull();
  const delayOps = await db.operation.findMany({
    where: {
      targetId: f.media.id,
      idempotencyKey: { startsWith: `provider-delay:${f.release.id}:` },
    },
  });
  expect(delayOps).toHaveLength(1);
  expect(delayOps[0]?.kind).toBe("reconcile_media");
});
