import { afterEach, expect, test } from "vitest";
import { rm } from "node:fs/promises";
import { automationTestHarness } from "#testing/automation.ts";
import { fileFixture } from "./test-support.ts";
import {
  MeasuredContentRejection,
  measuredQualityError,
  rejectUnstagedContentV1,
} from "./content-rejection.ts";
import {
  PublicReleaseAttributesSchema,
  QualityRulesSchema,
} from "#shared/api.ts";
import { evaluateRelease } from "#domain/quality.ts";
import { lockAcquisitionMedia } from "#infrastructure/acquisition-identity/locks.ts";
import { providerCandidateAdmission } from "#automation/provider-selection.ts";
import { compileQualityGuide } from "#domain/quality-guide/compile.ts";
import guides from "#domain/quality-guide/guide-fixture.json";
import { prepareResolvedEvidence } from "#migration/runtime-evidence.ts";
import type { QualityProfile, ReleaseAttributes } from "#shared/contract.ts";

const h = automationTestHarness(),
  directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

test.each([
  {
    kind: "movie",
    measuredBytes: null,
    workflow: "reconcile_movie_edition_v4",
  },
  {
    kind: "movie",
    measuredBytes: 100_000_000_001,
    workflow: "reconcile_movie_edition_v4",
  },
  {
    kind: "series",
    measuredBytes: 20_000_000_001,
    workflow: "reconcile_media",
  },
] as const)(
  "$kind content rejection (measured bytes $measuredBytes) keeps the transfer, releases its reservations, and admits another source",
  async ({ kind, measuredBytes, workflow }) => {
    const db = h.database(),
      series =
        kind === "series"
          ? await db.mediaItem.create({
              data: { kind: "series", title: "Coastlines", year: 2026 },
            })
          : null,
      f = await fileFixture(
        db,
        series === null ? undefined : { seriesId: series.id },
      );
    directories.push(f.directory);
    const acquired = await f.acquisition();
    const attempt = await db.acquisitionAttempt.findUniqueOrThrow({
      where: { id: acquired.attempt.id },
      include: { release: true, torrent: true },
    });
    if (attempt.torrent === null)
      throw new Error("Missing owned fixture transfer");
    await db.mediaProvider.upsert({
      where: { id: attempt.release.providerId },
      create: {
        id: attempt.release.providerId,
        enabled: true,
        seedingPolicy: { kind: "public" },
      },
      update: { enabled: true },
    });
    await db.releaseCandidate.update({
      where: { id: attempt.releaseId },
      data: { sourceEvidence: { infoHash: attempt.torrent.infoHash } },
    });
    await db.acquisitionAttempt.update({
      where: { id: attempt.id },
      data: {
        state: "validating",
        failure: { profileId: f.profile.id, profileVersion: f.profile.version },
      },
    });
    const rules =
      measuredBytes === null
        ? QualityRulesSchema.parse(f.profile.rules)
        : compileQualityGuide(kind, {
            revision: guides.revision,
            committedAt: guides.committedAt,
            ...guides.sources[kind],
          }).rules;
    const profile: QualityProfile = {
      id: f.profile.id,
      version: f.profile.version,
      ...rules,
    };
    const measured: ReleaseAttributes = {
      id: attempt.releaseId,
      providerId: attempt.release.providerId,
      title: attempt.release.title,
      ...PublicReleaseAttributesSchema.parse(attempt.release.attributes),
      quality: measuredBytes === null ? "WEB-720p" : "WEB-1080p",
      codec: "H264",
    };
    if (measuredBytes !== null && profile.resolved !== undefined) {
      measured.sizeBytes = measuredBytes;
      measured.videoCompatibility = "compatible";
      measured.resolvedEvidence = prepareResolvedEvidence(profile.resolved, {
        id: measured.id,
        title:
          kind === "series"
            ? "Coastlines.S01E01.1080p.WEB-DL.H264-Group"
            : "Test.Film.2026.1080p.WEB-DL.H264-GROUP",
        identityConfirmed: true,
        sizeBytes: measuredBytes,
        runtimeMinutes: kind === "series" ? 50 : 120,
        originalLanguage: "en",
        audioLanguages: ["en"],
        specialEpisode: false,
      });
    }
    const evaluation = evaluateRelease(measured, profile, [f.media.id]);
    if (measuredBytes !== null)
      expect(evaluation.reasons).toContain(
        "resolved_size_hard_ceiling_exceeded",
      );
    const error = measuredQualityError(
      measured,
      profile,
      f.media.id,
      evaluation,
    );
    if (!(error instanceof MeasuredContentRejection))
      throw new TypeError("Measured bad quality was not definitive");
    expect(
      await db.$transaction(async (tx) => {
        await lockAcquisitionMedia(tx, attempt.mediaIds);
        return rejectUnstagedContentV1(tx, attempt.id, error);
      }),
    ).toBe(true);
    expect(
      await db.acquisitionReservation.count({
        where: { attemptId: attempt.id },
      }),
    ).toBe(0);
    expect(
      await db.torrent.findUniqueOrThrow({ where: { id: attempt.torrent.id } }),
    ).toEqual(attempt.torrent);
    expect(
      await db.operation.findFirstOrThrow({
        where: {
          idempotencyKey: { startsWith: `content-rejection:${attempt.id}:` },
        },
      }),
    ).toMatchObject({ kind: workflow, targetId: f.media.id });
    const admission = await providerCandidateAdmission(h.context(), {
      releaseId: attempt.releaseId,
      mediaId: f.media.id,
      profile,
      rank: 0,
    });
    expect(admission.reason).toBe("release_previously_rejected");
    const alternative = await db.releaseCandidate.create({
      data: {
        providerId: attempt.release.providerId,
        providerReleaseId: crypto.randomUUID(),
        title: attempt.release.title,
        attributes: PublicReleaseAttributesSchema.parse(
          attempt.release.attributes,
        ),
        evaluation: {},
        mediaIds: attempt.mediaIds,
      },
    });
    const admittedAlternative = await providerCandidateAdmission(h.context(), {
      releaseId: alternative.id,
      mediaId: f.media.id,
      profile,
      rank: 0,
    });
    expect(admittedAlternative.accepted).toBe(true);
    expect(
      await db.libraryAsset.count({
        where: { coverage: { some: { mediaId: f.media.id } } },
      }),
    ).toBe(0);
  },
);
