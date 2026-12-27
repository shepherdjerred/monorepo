import {
  embeddedSubtitleFields,
  embeddedProbeEvidence,
} from "#automation/files/subtitle-lifecycle/embedded-data.ts";
import nodePath from "node:path";
import { effectiveRequestWhere } from "#infrastructure/request-claims.ts";
import { createHash } from "node:crypto";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import {
  extractEmbeddedSubtitle,
  MediaToolError,
  type MediaProbe,
} from "#filesystem/media-tools.ts";
import { validateSubtitle } from "#integrations/subtitle-validation.ts";
import { fileOperations } from "./file-operations.ts";
import {
  FileGuardError,
  type FileContext,
  type FilePlanEntry,
  type Transaction,
} from "./types.ts";
import { planEmbeddedStreamFacts } from "./subtitle-lifecycle/embedded-facts.ts";
import {
  embeddedLanguage,
  usableSubtitleStream,
} from "./subtitle-lifecycle/stream-eligibility.ts";
import { currentSubtitlePolicies } from "#infrastructure/subtitle-policy.ts";
import { canonicalLanguage } from "#domain/quality-guide/language.ts";
import { legacyRecoveryEpoch } from "#shared/legacy-markers.ts";

export async function stageEmbedded(input: {
  context: FileContext;
  kind: "movies" | "tv";
  source: string;
  probe: MediaProbe;
  mediaIds: string[];
  assetId: string;
  householdOriginal?: string | null | undefined;
  extract?: typeof extractEmbeddedSubtitle;
}): Promise<{
  subtitles: FilePlanEntry["embeddedSubtitles"];
  rejectedStreams: number[];
}> {
  const { context, kind, source, probe, mediaIds, assetId } = input;
  const extract = input.extract ?? extractEmbeddedSubtitle;
  if (!probe.streams.some((stream) => extractableStream(stream)))
    return { subtitles: [], rejectedStreams: [] };
  const wanted = await collectWantedEmbeddedLanguages(
    context.db,
    mediaIds,
    input.householdOriginal,
  );
  const roots = context.roots[kind];
  const subtitles: FilePlanEntry["embeddedSubtitles"] = [];
  const rejectedStreams: number[] = [];
  for (const stream of probe.streams) {
    const language = embeddedLanguage(stream.tags?.language);
    if (!eligibleStream(stream, language, wanted, { subtitles, probe }))
      continue;
    if (language === null || stream.codec_name === undefined)
      throw new Error("Eligible stream contract violated");
    await context.checkpoint("extracting-subtitle");
    const extracted = await tryExtractEmbedded(extract, {
      path: source,
      streamIndex: stream.index,
      codec: stream.codec_name,
    });
    if (extracted === null) {
      rejectedStreams.push(stream.index);
      continue;
    }
    const filename = `embedded.${extracted.format}`;
    const validation = validateEmbedded(
      extracted.bytes,
      filename,
      language,
      stream.tags?.title ?? "",
    );
    if (validation === null) {
      rejectedStreams.push(stream.index);
      continue;
    }
    const id = crypto.randomUUID();
    await fileOperations(context, roots, () =>
      Promise.reject(new Error("Embedded staging cannot publish")),
    ).readManifest(id);
    const directory = nodePath.join(roots.control, "embedded");
    await mkdir(directory, { recursive: true });
    if ((await realpath(directory)) !== directory)
      throw new FileGuardError("embedded_staging_unsafe");
    const relativePath = `embedded/${assetId}-${id}.${extracted.format}`;
    const bytes = Buffer.from(validation);
    await writeFile(nodePath.join(roots.control, relativePath), bytes, {
      flag: "wx",
      mode: 0o600,
    });
    subtitles.push({
      id,
      language,
      relativePath,
      checksum: createHash("sha256").update(bytes).digest("hex"),
      format: extracted.format,
      streamIndex: stream.index,
    });
  }
  return { subtitles, rejectedStreams };
}

async function collectWantedEmbeddedLanguages(
  db: FileContext["db"],
  mediaIds: string[],
  householdOriginal?: string | null,
): Promise<Set<string>> {
  const requests = await db.mediaRequest.findMany({
    where: { ...effectiveRequestWhere, mediaId: { in: mediaIds } },
  });
  const wanted = new Set(
    requests.flatMap((request) =>
      request.subtitleLanguages.map(
        (language) => embeddedLanguage(language) ?? language,
      ),
    ),
  );
  if ((canonicalLanguage(householdOriginal ?? "") ?? "en") !== "en")
    wanted.add("en");
  const policies = await currentSubtitlePolicies(db, mediaIds);
  for (const policy of policies)
    for (const target of policy.rules.targets)
      wanted.add(embeddedLanguage(target.language) ?? target.language);
  return wanted;
}

function extractableStream(stream: MediaProbe["streams"][number]): boolean {
  return (
    usableSubtitleStream(stream) &&
    ["subrip", "ass", "ssa", "webvtt", "mov_text", "text"].includes(
      stream.codec_name ?? "",
    )
  );
}

function eligibleStream(
  stream: MediaProbe["streams"][number],
  language: "en" | "zh-Hans" | null,
  wanted: Set<string>,
  {
    subtitles: found,
    probe,
  }: { subtitles: FilePlanEntry["embeddedSubtitles"]; probe: MediaProbe },
): boolean {
  return (
    extractableStream(stream) &&
    language !== null &&
    wanted.has(language) &&
    !found.some((item) => {
      const previous = probe.streams.find(
        (row) => row.index === item.streamIndex,
      );
      if (previous === undefined)
        throw new Error("Extracted subtitle stream disappeared");
      return (
        item.language === language &&
        previous.disposition?.forced === stream.disposition?.forced &&
        previous.disposition?.hearing_impaired ===
          stream.disposition?.hearing_impaired
      );
    })
  );
}

async function tryExtractEmbedded(
  extract: typeof extractEmbeddedSubtitle,
  input: Parameters<typeof extractEmbeddedSubtitle>[0],
) {
  try {
    return await extract(input);
  } catch (error) {
    if (
      error instanceof MediaToolError &&
      (error.reason === "limit" || error.reason === "failed")
    )
      return null;
    throw error;
  }
}

function validateEmbedded(
  bytes: Uint8Array,
  filename: string,
  language: string,
  title: string,
): string | null {
  // Malformed or ambiguous subtitle content is an expected provider boundary rejection.
  try {
    return validateSubtitle({
      bytes,
      filename,
      requireSimplified: language === "zh-Hans",
      provenanceText: title,
    }).text;
  } catch {
    return null;
  }
}

export async function commitEmbedded(input: {
  context: FileContext;
  tx: Transaction;
  entry: FilePlanEntry;
}): Promise<void> {
  const { context, tx, entry } = input;
  const facts = planEmbeddedStreamFacts(entry);
  for (const subtitle of entry.embeddedSubtitles) {
    const observed = facts?.streams.find(
      (row) => row.subtitleId === subtitle.id,
    );
    const path = nodePath.join(
      context.roots[entry.libraryKind].control,
      subtitle.relativePath,
    );
    const prepared = context.preparedEmbedded?.get(subtitle.id);
    if (
      prepared?.path !== path ||
      prepared.checksum !== subtitle.checksum ||
      context.contentProof === undefined ||
      (await context.contentProof.digest(path)) !== subtitle.checksum
    )
      throw new FileGuardError("embedded_content_changed");
    await tx.subtitleAsset.upsert({
      where: { id: subtitle.id },
      update: {},
      create: {
        ...embeddedSubtitleFields({
          entry,
          subtitle,
          bytes: prepared.bytes,
          observed,
        }),
        matchingEvidence: {
          ...embeddedProbeEvidence(facts, observed),
          assetVersion: 0,
          assetChecksum: entry.checksum,
          exactMediaMatch: true,
          videoVersionMatch: true,
          ...legacyRecoveryEpoch,
          generations: entry.generations,
        },
      },
    });
  }
}
