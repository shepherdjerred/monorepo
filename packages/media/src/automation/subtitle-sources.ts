import nodePath from "node:path";
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { z } from "zod";
import type { Prisma } from "#generated/prisma/client.ts";
import {
  AssrtProvider,
  OpenSubtitlesProvider,
} from "#integrations/subtitle-providers.ts";
import { IntegrationError } from "#integrations/http.ts";
import { extractSubtitleArchive } from "#filesystem/subtitle-archive.ts";
import type { MediaAutomationContext } from "./context.ts";
import type { FetchTransport } from "#integrations/http.ts";
import type { SubtitleTarget } from "#domain/subtitle-quality.ts";
import {
  subtitleProviderCandidateAllowedV1,
  type SubtitleSource,
  type SubtitleSearch,
} from "#domain/subtitle-maintenance/provider.ts";
import {
  openSubtitlesCatalogEvidenceV1,
  openSubtitlesSearchInputV1,
} from "#automation/subtitle-maintenance/provider-evidence.ts";

const normalize = (name: string) =>
  nodePath
    .basename(name)
    .replace(/\.(?:mkv|mp4|avi|m4v|srt|ass|ssa|vtt)$/iu, "")
    .replace(
      /[. _-](?:zh[._-]?(?:cn|hans)|chs|eng|en|简体|简中)(?:[. _-](?:forced|sdh|hi))*$/iu,
      "",
    )
    .toLowerCase()
    .replaceAll(/[ ._-]+/gu, ".");

/** Full release/version stem equality is deliberately stricter than title matching. */
export function subtitleVersionMatches(
  filename: string,
  sourceFilename: string,
): boolean {
  return normalize(filename) === normalize(sourceFilename);
}

export async function subtitleArchive(
  bytes: Uint8Array<ArrayBuffer>,
  input: SubtitleSearch,
  description: string,
): Promise<SubtitleSource> {
  let filename = "";
  const content = await extractSubtitleArchive({
    bytes,
    temporaryRoot: await realpath(tmpdir()),
    member: (members) => {
      const matches = members.filter(
        (member) =>
          !member.directory &&
          /\.(?:srt|ass|ssa|vtt)$/iu.test(member.name) &&
          subtitleVersionMatches(member.name, input.sourceFilename),
      );
      if (matches.length !== 1 || matches[0] === undefined)
        throw new IntegrationError("subtitles", "interaction-required");
      filename = matches[0].name;
      return filename;
    },
  });
  return {
    filename,
    description,
    bytes: content,
    actualLanguage: input.language,
    forced: null,
    hearingImpaired: null,
  };
}

export async function subtitleCredential(
  context: Pick<MediaAutomationContext, "db" | "cipher">,
  id: string,
): Promise<unknown> {
  const provider = await context.db.mediaProvider.findUniqueOrThrow({
    where: { id },
  });
  if (provider.credentialId === null)
    throw new IntegrationError(id, "authentication");
  const credential = await context.db.credential.findUniqueOrThrow({
    where: { id: provider.credentialId },
  });
  return JSON.parse(
    context.cipher.decrypt(credential.ciphertext, `provider:${id}`),
  );
}

/** Serialize distinct operations on the same file before reading their claims.
 * A finished lookup can still have an uncertain download. Only a recorded
 * candidate decision settles the claim. */
async function assertCandidateUnclaimed(
  tx: Prisma.TransactionClient,
  assetId: string,
  providerId: string,
  candidateId: string,
) {
  const locked = await tx.$queryRaw<
    { id: string }[]
  >`SELECT id FROM "LibraryAsset" WHERE id = ${assetId} FOR UPDATE`;
  if (locked.length !== 1) throw new IntegrationError(providerId, "conflict");
  const prior = await tx.$queryRaw<{ id: string }[]>`
    SELECT o.id FROM "Operation" o
    WHERE o."targetId" = ${assetId}
      AND o.kind IN ('acquire_subtitles', 'acquire_movie_subtitles_v4')
      AND o.result #>> '{subtitleDownload,providerId}' = ${providerId}
      AND o.result #>> '{subtitleDownload,candidateId}' = ${candidateId}
      AND NOT EXISTS (
        SELECT 1 FROM "SubtitleAsset" s
        WHERE s."assetId" = o."targetId" AND s."qualityStatus" IN ('accepted', 'rejected')
          AND s."matchingEvidence" ->> 'operationId' = o.id
      )
    LIMIT 1`;
  if (prior.length > 0)
    throw new IntegrationError(providerId, "outcome-unknown");
}

/** A durable claim prevents quota-consuming download-link calls from being blindly replayed. */
export async function claimSubtitleDownload(
  context: Pick<MediaAutomationContext, "db">,
  input: SubtitleSearch,
  providerId: string,
  candidateId: string,
): Promise<void> {
  if (input.downloadAuthority !== undefined) {
    input.downloadAuthority.assertActive();
    await input.downloadAuthority.authorize();
    input.downloadAuthority.assertActive();
  }
  await context.db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Operation" WHERE id = ${input.operationId} FOR UPDATE`;
    const operation = await tx.operation.findUniqueOrThrow({
      where: { id: input.operationId },
    });
    const existing = z
      .object({ subtitleDownload: z.unknown().optional() })
      .parse(operation.result ?? {});
    if (existing.subtitleDownload !== undefined)
      throw new IntegrationError(providerId, "outcome-unknown");
    if (
      operation.targetId !== null &&
      (operation.kind === "acquire_subtitles" ||
        operation.kind === "acquire_movie_subtitles_v4")
    )
      await assertCandidateUnclaimed(
        tx,
        operation.targetId,
        providerId,
        candidateId,
      );
    const eventId = crypto.randomUUID();
    const requestedAt = new Date().toISOString();
    const claim = {
      subtitleDownload: {
        eventId,
        providerId,
        candidateId,
        requestedAt,
      },
    };
    await tx.$executeRaw`UPDATE "Operation" SET result = COALESCE(result, '{}'::jsonb) || ${JSON.stringify(claim)}::jsonb, "updatedAt" = NOW() WHERE id = ${operation.id}`;
    await tx.applicationEvent.create({
      data: {
        id: eventId,
        kind: "subtitle_download_requested",
        payload: {
          operationId: operation.id,
          providerId,
          candidateId,
          requestedAt,
        },
      },
    });
  });
  try {
    input.downloadAuthority?.assertActive();
  } catch (error) {
    if (providerId === "assrt")
      throw new IntegrationError(providerId, "outcome-unknown");
    throw error;
  }
}

export async function fromOpenSubtitles(
  context: MediaAutomationContext,
  input: SubtitleSearch,
  transport?: FetchTransport,
): Promise<SubtitleSource | null> {
  const credential = z
    .object({
      apiKey: z.string(),
      userAgent: z.string(),
      username: z.string(),
      password: z.string(),
    })
    .parse(await subtitleCredential(context, "opensubtitles"));
  const provider = new OpenSubtitlesProvider(credential, transport);
  await provider.login(credential.username, credential.password);
  const search = openSubtitlesSearchInputV1(input);
  const { language } = search;
  const result = await provider.search(search);
  for (const candidate of result.candidates.slice(0, 10)) {
    if (candidate.attributes.language !== language) continue;
    if (
      !subtitleMetadataMatches(input, {
        forced: candidate.attributes.foreign_parts_only ?? null,
        hearingImpaired: candidate.attributes.hearing_impaired ?? null,
      })
    )
      continue;
    const files = candidate.attributes.files.filter((file) =>
      subtitleVersionMatches(file.file_name, input.sourceFilename),
    );
    if (files.length !== 1 || files[0] === undefined) continue;
    if (
      !subtitleProviderCandidateAllowedV1(
        input,
        "opensubtitles",
        String(files[0].file_id),
      )
    )
      continue;
    await claimSubtitleDownload(
      context,
      input,
      "opensubtitles",
      String(files[0].file_id),
    );
    const downloaded = await provider.download(files[0].file_id);
    if (!subtitleVersionMatches(downloaded.filename, input.sourceFilename))
      throw new IntegrationError("opensubtitles", "conflict");
    return {
      ...downloaded,
      description: candidate.attributes.release,
      actualLanguage: input.language,
      forced: candidate.attributes.foreign_parts_only ?? null,
      hearingImpaired: candidate.attributes.hearing_impaired ?? null,
      ...openSubtitlesCatalogEvidenceV1(
        input,
        candidate.attributes.feature_details,
      ),
    };
  }
  return null;
}

export type AssrtSubtitleSearch = SubtitleSearch & {
  setAssrtLookupDelay?: (seconds: number) => void;
};

export async function fromAssrt(
  context: MediaAutomationContext,
  input: AssrtSubtitleSearch,
  transport?: FetchTransport,
): Promise<SubtitleSource | null> {
  if (!["zh-Hans", "zh-CN"].includes(input.language)) return null;
  requireUntargetedProvider(input, "assrt");
  const credential = z
    .object({ token: z.string() })
    .parse(await subtitleCredential(context, "assrt"));
  const provider = new AssrtProvider(credential.token, transport);
  const intervalSeconds = await provider.paceLookup(
    105_000,
    input.assrtLookupInvocation ?? context.movieManagement?.execution,
  );
  input.setAssrtLookupDelay?.(intervalSeconds);
  const candidates = await provider.search(input.query);
  for (const candidate of candidates.slice(0, 5)) {
    const id = "id" in candidate ? candidate.id : candidate.fileid;
    const detail = await provider.detail(id);
    const members =
      detail.filelist?.filter((file) =>
        subtitleVersionMatches(file.f, input.sourceFilename),
      ) ?? [];
    if (members.length !== 1 || members[0] === undefined) continue;
    const candidateId = `${String(id)}:${members[0].f}`;
    if (!subtitleProviderCandidateAllowedV1(input, "assrt", candidateId))
      continue;
    await provider.waitForMetadataSlot();
    await claimSubtitleDownload(context, input, "assrt", candidateId);
    const bytes = await provider.downloadMember(id, members[0].f);
    return {
      filename: members[0].f,
      description: `${detail.videoname ?? ""} ${detail.producer?.source ?? ""}`,
      bytes,
      actualLanguage: input.language,
      forced: null,
      hearingImpaired: null,
    };
  }
  return null;
}

export function subtitleMetadataMatches(
  target: SubtitleTarget,
  source: { forced: boolean | null; hearingImpaired: boolean | null },
  allowMeasuredRegular = false,
): boolean {
  return (
    (target.forced === undefined ||
      source.forced === target.forced ||
      (allowMeasuredRegular &&
        !target.forced &&
        source.forced === null &&
        ["en", "zh-CN", "zh-Hans"].includes(target.language))) &&
    (target.hearingImpaired !== "required" ||
      source.hearingImpaired === true) &&
    (target.hearingImpaired !== "excluded" || source.hearingImpaired === false)
  );
}

export function regularDialogueRequirement(
  target: SubtitleTarget,
  source: { forced: boolean | null },
) {
  return target.forced === false && source.forced === null
    ? { regularDialogueRequiredV1: true }
    : {};
}

export function requireUntargetedProvider(
  target: SubtitleTarget,
  providerId: string,
): void {
  if (
    target.forced === true ||
    (target.hearingImpaired !== undefined && target.hearingImpaired !== "any")
  )
    throw new IntegrationError(providerId, "unsupported-target");
}
