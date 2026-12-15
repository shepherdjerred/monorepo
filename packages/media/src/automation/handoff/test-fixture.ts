import path from "node:path";
import { rm, writeFile } from "node:fs/promises";
import { afterAll, beforeAll } from "vitest";
import { z } from "zod";
import { startMediaTestPostgres } from "#testing/postgres.ts";
import { PrepareLibraryHandoffV2Schema } from "#shared/handoff-v2.ts";
import type { Database } from "#infrastructure/database.ts";
import { CredentialCipher } from "#application/security.ts";
import type { MediaActor } from "#application/auth.ts";
import { networkFixture } from "#migration/handoff-network/test-fixture.ts";
import { observeClaims } from "#migration/handoff-network/claims.ts";
import { readHandoffPlan } from "#migration/handoff-network/plan.ts";
import { handoffFixtureFiles } from "./fixture-files.ts";
import {
  importResolvedProfiles,
  snapshotHash,
} from "#migration/profile-import.ts";
import snapshot from "#migration/fixtures/resolved-profiles.json" with { type: "json" };
import {
  MigrationBundleSchema,
  BundleReportSchema,
  type MigrationSelectionSchema,
} from "#shared/migration-handoff.ts";
import {
  PrepareHandoffSchema,
  HandoffNetworkEvidenceSchema,
} from "#shared/handoff.ts";
import { QualityRulesSchema } from "#shared/api.ts";
import { PrismaMediaHandoff } from "#infrastructure/handoff/service.ts";
import { LEGACY_OBSERVER_CONFIG } from "#integrations/legacy-observer/config.ts";
import { prepareHandoffFiles } from "./files.ts";
import { finishHandoffPreparation } from "./plan.ts";
import type { PrepareHandoffProtocolSchema } from "#shared/handoff/protocol.ts";
import { createHandoffNetworkProducer } from "#migration/handoff-network/producer.ts";
import {
  MOVIE_EDITION_REGISTRY,
  type MovieEditionKey,
} from "#shared/movie-editions/registry.ts";

type FixtureReviewSelection = (input: {
  report: z.infer<typeof BundleReportSchema>;
}) => z.infer<typeof MigrationSelectionSchema>;

function fixtureReviewSelection(
  report: z.infer<typeof BundleReportSchema>,
  entry: z.infer<typeof BundleReportSchema>["entries"][number],
  selected: FixtureReviewSelection | undefined,
) {
  return (
    selected?.({ report }) ?? [
      {
        provenanceKey: entry.provenanceKey,
        evidenceHash: entry.observationHash,
      },
    ]
  );
}

export async function handoffFixture(
  db: Database,
  options: {
    fileName?: string;
    bytes?: Uint8Array;
    sourceKind?: "radarr" | "sonarr";
    initialEdition?: MovieEditionKey;
    memberAccountId?: string;
    canonicalStorage?: boolean;
    movieMetadata?: {
      year: number;
      runtimeMinutes: number;
      originalLanguage: string;
    };
    prepareRequest?: (input: {
      request: z.infer<typeof PrepareHandoffSchema>;
      report: z.infer<typeof BundleReportSchema>;
    }) => z.input<typeof PrepareHandoffProtocolSchema>;
    subtitlePolicyResolution?: "unresolved" | "require_simplified";
    reviewSelection?: FixtureReviewSelection;
    extendReport?: (input: {
      report: z.infer<typeof BundleReportSchema>;
      manifest: z.infer<typeof MigrationBundleSchema>;
      target: string;
    }) => Promise<void>;
  } = {},
) {
  const { file, roots, tv, canonicalRoots } = await handoffFixtureFiles(
    db,
    options,
  );
  const network = await handoffNetworkFixture(db, options.movieMetadata);
  network.actor.plexAccountId = BigInt(
    `0x${crypto.randomUUID().replaceAll("-", "")}`,
  ).toString();
  await db.mediaUser.update({
    where: { id: network.actor.id },
    data: { plexAccountId: network.actor.plexAccountId },
  });
  await db.credential.update({
    where: { userId_kind: { userId: network.actor.id, kind: "plex" } },
    data: {
      ciphertext: network.context.cipher.encrypt(
        JSON.stringify({ token: "synthetic-fixture-token" }),
        `plex:${network.actor.plexAccountId}`,
      ),
    },
  });
  const fileName = options.fileName ?? "Film.mkv";
  const target = path.join(
    options.sourceKind === "sonarr" ? tv.library : roots.library,
    fileName,
  );
  const canonicalTarget = path.join(
    options.sourceKind === "sonarr" ? canonicalRoots.tv : canonicalRoots.movies,
    fileName,
  );
  const bytes = options.bytes ?? "Synthetic immutable media";
  await writeFile(target, bytes);
  const resolved = importResolvedProfiles(snapshot).find(
    (inventory) => inventory.source === (options.sourceKind ?? "radarr"),
  )?.profiles[0];
  if (resolved === undefined) throw new Error("Resolved fixture missing");
  resolved.profile.formatItems = [];
  const rules = { ...QualityRulesSchema.parse(file.profile.rules), resolved };
  await db.qualityProfile.update({
    where: { id: file.profile.id },
    data: { rules },
  });
  await db.qualityProfileVersion.create({
    data: { profileId: file.profile.id, version: 0, rules },
  });
  const oldBundle = await db.migrationBundle.findUniqueOrThrow({
    where: { id: network.review.bundleId },
  });
  const manifest = MigrationBundleSchema.parse(oldBundle.manifest);
  manifest.bundleHash = snapshotHash({
    original: manifest.bundleHash,
    directory: file.directory,
  });
  for (const mapping of manifest.rootMappings)
    mapping.canonicalRoot =
      mapping.sourceRoot === "/movies"
        ? canonicalRoots.movies
        : canonicalRoots.tv;
  const report = BundleReportSchema.parse(network.review.report);
  const mediaEntry = report.entries[0];
  const capture = manifest.captures.find(
    (item) => item.sourceKind === (options.sourceKind ?? "radarr"),
  );
  if (capture === undefined || mediaEntry?.sourceRecord.kind !== "media")
    throw new Error("Media report fixture missing");
  mediaEntry.sourceRecord.profileSourceId = String(resolved.profile.id);
  mediaEntry.captureHash = capture.captureHash;
  const sourceRecord = {
    kind: "file" as const,
    sourceId: "file1",
    mediaSourceIds: ["1"],
    path: `${options.sourceKind === "sonarr" ? "/tv" : "/movies"}/${fileName}`,
    sizeBytes: Buffer.byteLength(bytes),
    checksum: null,
    downloadHash: null,
    qualitySourceId: "3",
  };
  const fileEntry = {
    ...mediaEntry,
    sourceRecord,
    captureHash: capture.captureHash,
    sourceId: "file1",
    kind: "file" as const,
    provenanceKey: snapshotHash({ file: target }),
    observationHash: snapshotHash(sourceRecord),
  };
  report.entries.push(fileEntry);
  const requestRecord = {
    kind: "request" as const,
    sourceId: "request1",
    requesterSourceId: "requester1",
    plexAccountId: network.actor.plexAccountId,
    requesterMappingEvidenceHash: snapshotHash(network.actor.id),
    externalIds: { tmdb: z.number().parse(network.media.tmdbId) },
    scope: "movie" as const,
    seasons: [],
    active: true,
  };
  const requestEntry = {
    ...mediaEntry,
    sourceRecord: requestRecord,
    sourceId: requestRecord.sourceId,
    kind: requestRecord.kind,
    provenanceKey: snapshotHash({ request: network.media.id }),
    observationHash: snapshotHash(requestRecord),
  };
  report.entries.push(requestEntry);
  await options.extendReport?.({ report, manifest, target });
  for (const entry of report.entries)
    entry.observationHash = snapshotHash(z.json().parse(entry.sourceRecord));
  report.bundleHash = manifest.bundleHash;
  report.reportHash = snapshotHash({
    source: report.reportHash,
    file: fileEntry,
    request: requestEntry,
  });
  const bundle = await db.migrationBundle.create({
    data: { bundleHash: manifest.bundleHash, manifest },
  });
  const review = await db.migrationBundleReview.create({
    data: {
      bundleId: bundle.id,
      actorId: network.actor.id,
      reportHash: report.reportHash,
      report,
      selection: fixtureReviewSelection(
        report,
        mediaEntry,
        options.reviewSelection,
      ),
      recoveryEpoch: 0,
      runtimeVersion: 0,
      status: "approved",
      approvedAt: new Date(),
    },
  });
  const request = PrepareHandoffSchema.parse({
    bundleReviewId: review.id,
    bundleReviewVersion: 0,
    bundleHash: manifest.bundleHash,
    reportHash: report.reportHash,
    recoveryEpoch: 0,
    runtimeVersion: 0,
    purpose: "recovery",
    activation: "activate",
    subtitlePolicies: report.entries
      .filter((entry) => entry.kind === "subtitle_preference")
      .map((entry) => ({
        provenanceKey: entry.provenanceKey,
        expectedPolicyVersion: -1,
        chinese: options.subtitlePolicyResolution ?? "unresolved",
      })),
    selected: [
      ...report.entries
        .filter(
          (entry) =>
            entry.kind === "subtitle" ||
            entry.kind === "torrent" ||
            entry.kind === "subtitle_preference",
        )
        .map((entry) => ({
          provenanceKey: entry.provenanceKey,
          evidenceHash: entry.observationHash,
        })),
      {
        provenanceKey: fileEntry.provenanceKey,
        evidenceHash: fileEntry.observationHash,
      },
      {
        provenanceKey: requestEntry.provenanceKey,
        evidenceHash: requestEntry.observationHash,
      },
    ],
    profiles: [
      {
        captureId: capture.captureId,
        sourceProfileId: String(resolved.profile.id),
        profileId: file.profile.id,
        version: 0,
        snapshotHash: resolved.snapshotHash,
      },
    ],
  });
  const commands = new PrismaMediaHandoff(db);
  const result = await commands.prepare(
    network.actor,
    crypto.randomUUID(),
    options.prepareRequest?.({ request, report }) ?? request,
  );
  const planId = z.uuid().parse(result.handoffId);
  network.quiescence.targetsDigest = snapshotHash(
    LEGACY_OBSERVER_CONFIG.legacyDeployments,
  );
  const plexItem = {
    ratingKey: "fixture",
    title: network.media.title,
    type: "movie",
    librarySectionID: 1,
    ...(options.initialEdition === undefined ||
    options.initialEdition === "default"
      ? {}
      : {
          editionTitle:
            MOVIE_EDITION_REGISTRY[options.initialEdition].plexLabel,
        }),
    Guid: [{ id: `tmdb://${String(network.media.tmdbId)}` }],
    Media: [
      {
        Part: [
          { id: 1, file: canonicalTarget, size: Buffer.byteLength(bytes) },
        ],
      },
    ],
  };
  network.context.plex.libraryPage = () =>
    Promise.resolve({ total: 1, items: [plexItem] });
  network.context.plex.metadata = () => Promise.resolve(plexItem);
  network.context.canonicalRoots = canonicalRoots;
  const observe = async () => {
    const stored = await db.mediaHandoffPlan.findUniqueOrThrow({
      where: { id: planId },
    });
    if ("schemaVersion" in z.record(z.string(), z.json()).parse(stored.scope))
      return createHandoffNetworkProducer(network.context)(planId);
    const quiescence = await network.context.observer.observe();
    const mounts = await network.context.observer.observeMountBindings([
      {
        sourceDeployment: "media-radarr",
        sourceContainer: "container-0",
        sourceRoot: "/movies",
        canonicalDeployment: "media-media-files",
        canonicalContainer: "media-files",
        canonicalRoot: canonicalRoots.movies,
      },
      {
        sourceDeployment: "media-sonarr",
        sourceContainer: "container-0",
        sourceRoot: "/tv",
        canonicalDeployment: "media-media-files",
        canonicalContainer: "media-files",
        canonicalRoot: canonicalRoots.tv,
      },
    ]);
    const evidence = HandoffNetworkEvidenceSchema.parse({
      schemaVersion: 1,
      planId,
      recoveryEpoch: 0,
      quiescence,
      mounts,
      capturedAt: new Date().toISOString(),
      expiresAt: quiescence.expiresAt,
      claims: await observeClaims(
        network.context,
        await readHandoffPlan(db, planId),
        new AbortController().signal,
      ),
      plex: [
        {
          mediaId: network.media.id,
          ratingKey: "fixture",
          sectionId: "1",
          canonicalPath: canonicalTarget,
          identityHash: snapshotHash(plexItem),
        },
      ],
      torrents: [],
    });
    return db.mediaHandoffObservation.create({
      data: {
        planId,
        kind: "network",
        evidence,
        evidenceHash: snapshotHash(z.json().parse(evidence)),
        observedAt: new Date(),
        expiresAt: new Date(evidence.expiresAt),
      },
    });
  };
  const context = { files: file.context, workerPodUid: "files-pod-uid" };
  async function ready(approver?: MediaActor) {
    await observe();
    const proof = await prepareHandoffFiles(context, planId);
    await finishHandoffPreparation(db, planId, proof);
    const detail = await commands.detail(network.actor, planId);
    const applied = await commands.apply(
      approver ?? network.actor,
      crypto.randomUUID(),
      planId,
      {
        expectedVersion: detail.version,
        planHash: z.string().parse(detail.planHash),
        recoveryEpoch: 0,
        runtimeVersion: 0,
        ...("schemaVersion" in detail.scope
          ? { schemaVersion: detail.scope.schemaVersion }
          : { acknowledgeProtectedLegacySources: true as const }),
        acknowledgeRecoveryHolds: true,
      },
    );
    await observe();
    return {
      input: { planId, operationId: z.uuid().parse(applied.operationId) },
      prepared: await prepareHandoffFiles(context, planId),
    };
  }
  return {
    ...file,
    network,
    context,
    commands,
    planId,
    target,
    bytes,
    ready,
    observe,
    request,
  };
}

async function handoffNetworkFixture(
  db: Database,
  movieMetadata?: {
    year: number;
    runtimeMinutes: number;
    originalLanguage: string;
  },
) {
  const cipher = new CredentialCipher(Buffer.alloc(32, 7).toString("base64"));
  return movieMetadata === undefined
    ? networkFixture(db, cipher)
    : networkFixture(db, cipher, "server", { movieMetadata });
}

export function handoffTestCluster() {
  let cluster: Awaited<ReturnType<typeof startMediaTestPostgres>>;
  const directories: string[] = [];
  beforeAll(async () => {
    cluster = await startMediaTestPostgres();
  }, 60_000);
  afterAll(async () => {
    await cluster.close();
    for (const directory of directories)
      await rm(directory, { recursive: true, force: true });
  });
  return {
    get database() {
      return cluster.database;
    },
    directories,
    async fixture(options?: Parameters<typeof handoffFixture>[1]) {
      const value = await handoffFixture(cluster.database, options);
      directories.push(value.directory);
      return value;
    },
  };
}

export function prepareMigrationV2SelectedFiles(input: {
  request: z.infer<typeof PrepareHandoffSchema>;
  report: z.infer<typeof BundleReportSchema>;
}) {
  return PrepareLibraryHandoffV2Schema.parse({
    ...input.request,
    schemaVersion: 2,
    purpose: "migration",
    movies: [],
    selected: input.report.entries
      .filter((entry) => entry.kind === "file")
      .map((entry) => ({
        provenanceKey: entry.provenanceKey,
        evidenceHash: entry.observationHash,
      })),
  });
}
