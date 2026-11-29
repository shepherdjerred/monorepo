import { expect, test } from "vitest";
import { randomBytes } from "node:crypto";
import { automationTestHarness } from "#testing/automation.ts";
import { createAcquisitionActivities } from "#automation/acquisition.ts";
import {
  loadProfile,
  searchCandidates,
} from "#automation/acquisition-candidates.ts";
import { StoredCandidateSchema } from "#automation/providers.ts";
import { queueOperation } from "#automation/store.ts";
import { acquisitionInvocation } from "#automation/acquisition-management/invocation.ts";
import { compileQualityGuide } from "#domain/quality-guide/compile.ts";
import guides from "#domain/quality-guide/guide-fixture.json";
import { defaultScope } from "#shared/editions/scope.ts";
import { targetWhere } from "#infrastructure/editions/targets.ts";
import { lockDefaultScopes } from "#infrastructure/editions/locks.ts";
import { readSeriesPackSelectionV1 } from "#infrastructure/acquisition-identity/series-pack/selection.ts";

const h = automationTestHarness();

test.each([true, false])(
  "the ranked series pack reserves and journals as a unit when sibling profiles agree (%s)",
  async (sameProfile) => {
    const db = h.database();
    const f = await h.fixture("123", { kind: "episode" });
    if (f.series === null) throw new Error("Fixture series missing");
    const series = await db.mediaItem.update({
      where: { id: f.series.id },
      data: { originalLanguage: "en", year: 2020 },
    });
    await db.mediaItem.update({
      where: { id: f.media.id },
      data: { originalLanguage: "en", runtimeMinutes: 50 },
    });
    const sibling = await db.mediaItem.create({
      data: {
        kind: "episode",
        title: "Second season premiere",
        parentId: series.id,
        seasonNumber: 2,
        episodeNumber: 1,
        originalLanguage: "en",
        runtimeMinutes: 50,
      },
    });
    const { rules } = compileQualityGuide("series", {
      revision: guides.revision,
      committedAt: guides.committedAt,
      ...guides.sources.series,
    });
    const progressive = await db.qualityProfile.create({
      data: {
        name: "Progressive series",
        rules,
        versions: { create: { version: 0, rules } },
      },
    });
    await db.$transaction(async (tx) => {
      await lockDefaultScopes(
        tx,
        [defaultScope(f.media.id), defaultScope(sibling.id)],
        { createMissing: true },
      );
      await tx.mediaIntent.update({
        where: targetWhere(defaultScope(f.media.id)),
        data: { profileId: progressive.id },
      });
      await tx.mediaIntent.update({
        where: targetWhere(defaultScope(sibling.id)),
        data: {
          profileId: sameProfile ? progressive.id : f.profile.id,
          automationEpoch: 0,
          desiredPresence: true,
          monitoring: true,
        },
      });
    });
    const payload = { mediaId: f.media.id, generation: f.input.generation };
    const operationId = await queueOperation(db, {
      key: crypto.randomUUID(),
      kind: "reconcile_media",
      targetId: f.media.id,
      payload,
    });
    const input = { operationId, ...payload };
    const pack = StoredCandidateSchema.parse({
      ...f.source,
      providerReleaseId: crypto.randomUUID(),
      title: `${series.title}.2020.S01-S02.2160p.WEB-DL.H265-GROUP`,
      sizeBytes: 12_000_000_000,
    });
    const infoHash = randomBytes(20).toString("hex");
    const single = StoredCandidateSchema.parse({
      ...f.source,
      infoHash,
      download: { kind: "magnet", value: `magnet:?xt=urn:btih:${infoHash}` },
      providerReleaseId: crypto.randomUUID(),
      title: `${series.title}.2020.S01E01.1080p.WEB-DL.H264-GROUP`,
      sizeBytes: 4_000_000_000,
    });
    const context = h.context();
    context.providers = {
      withProvider: async (_providerId, work) =>
        work({ search: () => Promise.resolve([single, pack]) }),
    };
    const profile = await loadProfile(db, f.media.id);
    if (profile === null) throw new Error("Progressive profile missing");
    const discovery = await acquisitionInvocation(context, input);
    const ranked = await searchCandidates(discovery, f.media.id, profile, {
      operation: input,
    });
    const candidates = await db.releaseCandidate.findMany({
      where: { id: { in: ranked } },
    });
    expect(
      ranked.map(
        (id) =>
          candidates.find((candidate) => candidate.id === id)
            ?.providerReleaseId,
      ),
    ).toEqual([pack.providerReleaseId, single.providerReleaseId]);
    const activities = createAcquisitionActivities(context);
    const result = await activities.reconcileMediaIntent(input);
    expect(result).toMatchObject({ status: "acquire" });
    const attempt = await db.acquisitionAttempt.findUniqueOrThrow({
      where: { operationId },
      include: { release: true, reservations: true },
    });
    const expectedIds = sameProfile ? [f.media.id, sibling.id] : [f.media.id];
    expect(attempt.release.providerReleaseId).toBe(
      sameProfile ? pack.providerReleaseId : single.providerReleaseId,
    );
    expect(attempt.reservations.map(({ mediaId }) => mediaId).sort()).toEqual(
      expectedIds.sort(),
    );
    const recorded = readSeriesPackSelectionV1(
      await db.operation.findUniqueOrThrow({ where: { id: operationId } }),
    );
    if (sameProfile) expect(recorded?.releaseId).toBe(attempt.releaseId);
    else expect(recorded).toBeNull();
    expect(await activities.reconcileMediaIntent(input)).toMatchObject({
      status: "acquire",
      attemptId: attempt.id,
    });
  },
);
