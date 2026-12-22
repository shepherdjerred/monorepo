import path from "node:path";
import { z } from "zod";
import type { Prisma } from "#generated/prisma/client.ts";
import type { PublicationAssetSnapshot } from "#shared/publication-proof/intent.ts";
import {
  NativeSubtitleSnapshotSchema,
  type NativeSubtitleSnapshot,
} from "#shared/native-subtitles.ts";
import {
  PublicationSubtitleLineageSchema,
  type SubtitleLineageFile,
  type SubtitleLineageJournal,
} from "#shared/publication-proof/subtitle-lineage.ts";
import { nativeJson } from "#shared/encoding/json.ts";
import { snapshotHash } from "#shared/encoding/hash.ts";
import { subtitleDestination } from "#domain/subtitle-path.ts";
import { publicationPhysicalSnapshot } from "./projection.ts";

type InstalledSubtitleInput = {
  subtitle: NativeSubtitleSnapshot;
  video: {
    path: string;
    checksum: string;
    mediaIds: string[];
    libraryKind: "movies" | "tv";
  };
  videoBindings: { version: number; epoch: number }[];
};

const digest = (value: unknown) => snapshotHash(nativeJson(value));
type LineageAsset = PublicationAssetSnapshot;

const InstallationEvidenceSchema = z.object({
  assetVersion: z.int().nonnegative(),
  assetChecksum: z.string(),
  exactMediaMatch: z.literal(true),
  videoVersionMatch: z.literal(true),
  recoveryEpoch: z.int().nonnegative(),
  generations: z.record(z.string(), z.int().nonnegative()),
});

/** Every original caption survives exactly or through its own receipt; extras prove their own installation. */
export async function publicationSubtitleLineage(
  tx: Prisma.TransactionClient,
  input: {
    baseline: LineageAsset;
    current: LineageAsset;
    libraryKind: "movies" | "tv";
  },
) {
  const { baseline, current } = input;
  if (
    current.version !== baseline.version ||
    current.ownershipEpoch !== baseline.ownershipEpoch
  )
    throw new Error("Publication physical video version or epoch changed");
  const { subtitles: _before, ...beforeVideo } =
    publicationPhysicalSnapshot(baseline);
  const { subtitles: _after, ...afterVideo } =
    publicationPhysicalSnapshot(current);
  if (digest(beforeVideo) !== digest(afterVideo))
    throw new Error("Publication physical video lineage changed");
  const videoBindings = [
    { version: baseline.version, epoch: baseline.ownershipEpoch },
  ];
  const files: SubtitleLineageFile[] = [];
  const journals: SubtitleLineageJournal[] = [];
  const installations: z.infer<
    typeof PublicationSubtitleLineageSchema
  >["installations"] = [];
  const replacements: { beforeId: string; afterId: string }[] = [];
  const artifactIdentities: z.infer<
    typeof PublicationSubtitleLineageSchema
  >["artifactIdentities"] = [];
  const history: unknown[] = [[]];
  const matched = new Set<string>();
  for (const original of baseline.subtitles) {
    const subtitle = NativeSubtitleSnapshotSchema.parse(original);
    if (subtitle.storageKind === "embedded") {
      assertEmbedded(current, subtitle.id, subtitle);
      matched.add(subtitle.id);
      continue;
    }
    const actual = current.subtitles.find((item) => item.id === subtitle.id);
    if (actual !== undefined) {
      if (matched.has(actual.id) || digest(actual) !== digest(subtitle))
        throw new Error("Publication sidecar lineage changed");
      matched.add(actual.id);
      continue;
    }
    const stored = await tx.subtitleAsset.findUnique({
      where: { id: subtitle.id },
      select: { state: true },
    });
    if (stored?.state !== "replaced")
      throw new Error("Publication sidecar lineage changed");
  }
  for (const item of current.subtitles.filter(
    (subtitle) => !matched.has(subtitle.id),
  )) {
    const installed = await settledInstalledSubtitle(tx, {
      subtitle: NativeSubtitleSnapshotSchema.parse(item),
      video: {
        path: current.path,
        checksum: current.checksum,
        mediaIds: current.coverage
          .filter((row) => row.current)
          .map((row) => row.mediaId),
        libraryKind: input.libraryKind,
      },
      videoBindings,
    });
    installations.push(installed.installation);
    history.push(installed.history);
  }
  const lineage =
    digest(baseline.subtitles) === digest(current.subtitles)
      ? undefined
      : PublicationSubtitleLineageSchema.parse({
          baselineHash: digest(baseline.subtitles),
          currentHash: digest(current.subtitles),
          historyHash: digest(history),
          replacements,
          artifactIdentities,
          files,
          journals,
          installations,
        });
  return { lineage };
}

function assertEmbedded(
  current: LineageAsset,
  id: string,
  unchanged: LineageAsset["subtitles"][number],
) {
  if (
    digest(current.subtitles.find((item) => item.id === id)) !==
    digest(unchanged)
  )
    throw new Error("Publication embedded subtitle lineage changed");
}

async function settledInstalledSubtitle(
  tx: Prisma.TransactionClient,
  input: InstalledSubtitleInput,
) {
  const original = input.subtitle;
  const evidence = InstallationEvidenceSchema.parse(original.matchingEvidence);
  const provenance = z
    .object({
      format: z.enum(["srt", "ass", "ssa", "vtt"]),
      checksum: z.string(),
    })
    .parse(original.provenance);
  if (
    original.storageKind !== "sidecar" ||
    original.version !== 1 ||
    original.qualityStatus !== "accepted" ||
    original.checksum === null ||
    original.checksum !== original.contentChecksum ||
    original.checksum !== provenance.checksum ||
    original.videoChecksum !== input.video.checksum ||
    original.videoChecksum !== evidence.assetChecksum ||
    original.videoVersion !== evidence.assetVersion ||
    original.ownershipEpoch !== evidence.recoveryEpoch ||
    !input.videoBindings.some(
      (item) =>
        item.version === original.videoVersion &&
        item.epoch === original.ownershipEpoch,
    ) ||
    snapshotHash(Object.keys(evidence.generations).sort()) !==
      snapshotHash([...input.video.mediaIds].sort()) ||
    original.path !==
      subtitleDestination({
        videoPath: input.video.path,
        language: original.language,
        forced: original.forced,
        hearingImpaired: original.hearingImpaired,
        format: provenance.format,
      })
  )
    throw new Error("Additional subtitle installation binding changed");
  const operations = await installationOperations(tx, original);
  const journals: SubtitleLineageJournal[] = operations.map((operation) => ({
    operationId: operation.id,
    kind: "import" as const,
    source: path.join(
      `/data/${input.video.libraryKind}/.media-control/subtitles`,
      `${original.id}.${provenance.format}`,
    ),
    target: z.string().parse(original.path),
    sha256: z.string().parse(original.checksum),
    previousSha256: null,
  }));
  return {
    installation: { subtitleId: original.id, journals },
    history: { operations, original },
  };
}

async function manualInstallationOperation(
  tx: Prisma.TransactionClient,
  original: NativeSubtitleSnapshot,
) {
  const { uploadedBy } = z
    .object({ uploadedBy: z.uuid() })
    .parse(original.provenance);
  z.object({ ownerConfirmed: z.literal(true) }).parse(
    original.matchingEvidence,
  );
  const operation = await tx.operation.findUniqueOrThrow({
    where: { idempotencyKey: `manual-subtitle:${original.id}` },
  });
  const payload = z
    .object({ subtitleId: z.uuid(), recoveryEpoch: z.int() })
    .parse(operation.payload);
  if (
    operation.kind !== "install_subtitle" ||
    operation.targetId !== original.assetId ||
    operation.userId !== uploadedBy ||
    payload.subtitleId !== original.id ||
    payload.recoveryEpoch !== original.ownershipEpoch
  )
    throw new Error("Additional subtitle operation changed");
  return [{ id: operation.id, payload: operation.payload }];
}

async function installationOperations(
  tx: Prisma.TransactionClient,
  original: NativeSubtitleSnapshot,
) {
  if (original.providerId === "manual")
    return manualInstallationOperation(tx, original);
  const evidence = z
    .object({
      targetAuthority: z.string(),
      target: z.object({
        language: z.string(),
        forced: z.boolean().optional(),
        hearingImpaired: z.enum(["any", "required", "excluded"]).optional(),
      }),
    })
    .parse(original.matchingEvidence);
  if (
    evidence.target.language !== original.language ||
    (evidence.target.forced !== undefined &&
      evidence.target.forced !== original.forced) ||
    (evidence.target.hearingImpaired === "required" &&
      original.hearingImpaired !== true) ||
    (evidence.target.hearingImpaired === "excluded" &&
      original.hearingImpaired !== false)
  )
    throw new Error("Additional subtitle target changed");
  const rows = await tx.operation.findMany({
    where: {
      kind: "acquire_subtitles",
      targetId: original.assetId,
      payload: { path: ["recoveryEpoch"], equals: original.ownershipEpoch },
    },
    orderBy: { id: "asc" },
    take: 101,
  });
  if (rows.length > 100)
    throw new Error("Subtitle installation lookup exceeds bound");
  const matches = rows.flatMap((row) => {
    const payload = z
      .object({
        assetId: z.string(),
        recoveryEpoch: z.int(),
        language: z.string(),
        forced: z.boolean().optional(),
        hearingImpaired: z.enum(["any", "required", "excluded"]).optional(),
        targetAuthority: z.string().optional(),
      })
      .parse(row.payload);
    const target = {
      language: payload.language,
      ...(payload.forced === undefined ? {} : { forced: payload.forced }),
      ...(payload.hearingImpaired === undefined
        ? {}
        : { hearingImpaired: payload.hearingImpaired }),
    };
    return payload.assetId === original.assetId &&
      payload.recoveryEpoch === original.ownershipEpoch &&
      payload.targetAuthority === evidence.targetAuthority &&
      snapshotHash(target) === snapshotHash(z.json().parse(evidence.target))
      ? [{ id: row.id, payload: row.payload }]
      : [];
  });
  if (matches.length === 0)
    throw new Error("Additional subtitle installation is unproven");
  return matches;
}
