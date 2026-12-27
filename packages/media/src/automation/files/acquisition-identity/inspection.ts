import nodePath from "node:path";
import { resolveTvMemberCoordinates } from "#domain/acquisition-identity/tv-member.ts";
import { normalizeMediaTitle } from "#domain/release-name/title.ts";
import type { Database } from "#infrastructure/database.ts";
import { DefaultAcquisitionIdentitySchema } from "#shared/acquisition/library-management.ts";
import { fileIdentityEvidence, type IdentityTorrentFile } from "./evidence.ts";
import type { AcquisitionAttempt } from "#generated/prisma/client.ts";
import { FileGuardError } from "#automation/files/types.ts";

/** Preserve the exact optional historical evidence branch and strict new parser. */
export function inspectionIdentity(raw: unknown, file: IdentityTorrentFile) {
  const identity =
    raw === null ? null : DefaultAcquisitionIdentitySchema.parse(raw);
  const evidence =
    identity === null ? undefined : fileIdentityEvidence(identity, file);
  return { identity, evidence };
}

export function assertInspectionCoordinator(
  attempt: Pick<AcquisitionAttempt, "operationId" | "coordinatorOperationId">,
  expected: string | undefined,
) {
  if (
    expected !== undefined &&
    (attempt.coordinatorOperationId ?? attempt.operationId) !== expected
  )
    throw new FileGuardError("acquisition_obsolete");
}

export function assertInspectionCandidateCount(
  media: readonly { kind: string }[],
  count: number,
) {
  if (count === 0) throw new FileGuardError("video_missing");
  if (count !== 1 && media.some((item) => item.kind === "movie"))
    throw new FileGuardError("movie_files_ambiguous");
}

export function assertInspectionPlanPresent(
  plan: unknown,
  required: boolean | undefined,
) {
  if (plan === null && required === true)
    throw new FileGuardError("staging_plan_required");
}

const EXTRA_SUBDIRECTORY =
  /^(?:samples?|extras?|behind[\s._-]+the[\s._-]+scenes|deleted[\s._-]+scenes|featurettes?|interviews?|scenes|shorts|trailers?|other|sps?|ncop|nced|@eadir|\.appledouble)$/iu;
const EXTRA_FILENAME =
  /(?:^|[._ -])(?:sample|featurettes?|trailer)(?:[._ -]|$)|[._ -]extras(?:[._ -]|$)|-(?:behindthescenes|deleted|featurette|interview|scene|short|trailer|other)(?:\.[^.]+)?$/iu;
const MIN_MAIN_MOVIE_BYTES = 500 * 1024 * 1024;
const MAIN_MOVIE_SIZE_RATIO = 5;

/**
 * Excludes sample/extra videos and OS metadata without dropping a main feature
 * in a combined folder (such as `Movie and Sample/Movie.mkv`) or a series named
 * `Extras` or `.hack`.
 */
export function isSampleOrExtraFile(relativePath: string): boolean {
  const segments = relativePath.split(/[\\/]+/u).filter(Boolean);
  const fileName = segments.pop() ?? "";
  if (fileName.startsWith("._")) return true;
  const subdirs = segments.slice(1);
  if (
    subdirs.some(
      (segment) =>
        (segment.startsWith(".") && !/^\.hack\b/iu.test(segment)) ||
        EXTRA_SUBDIRECTORY.test(segment),
    )
  )
    return true;
  if (
    segments.length === 1 &&
    segments[0] !== undefined &&
    /^(?:samples?|featurettes?|trailers?|@eadir|\.appledouble)$/iu.test(
      segments[0],
    )
  )
    return true;
  return EXTRA_FILENAME.test(fileName);
}

/**
 * When a movie torrent includes unlabeled bonus clips alongside the main
 * feature, pick the main feature if it is at least 500 MiB and at least 5x
 * larger than every other surviving video file.
 */
export function selectMovieFeature(
  files: readonly IdentityTorrentFile[],
): IdentityTorrentFile[] {
  if (files.length <= 1) return [...files];
  const sorted = [...files].toSorted((a, b) => b.size - a.size);
  const [largest, second] = sorted;
  if (
    largest !== undefined &&
    second !== undefined &&
    largest.size >= MIN_MAIN_MOVIE_BYTES &&
    largest.size >= second.size * MAIN_MOVIE_SIZE_RATIO
  )
    return [largest];
  return [...files];
}

/**
 * The videos of a download that belong to what was asked for. A season pack can
 * end with a special under an ordinary number: Amazon sells "The Abominable
 * Bride" as Sherlock S03E04, and the catalog has it as a special. Such a file is
 * left out when it carries that special's title. Any other number the catalog
 * does not know may mean the whole pack is numbered differently, so it stays and
 * stops the import.
 */
export async function requestedFiles(
  db: Database,
  raw: unknown,
  downloaded: IdentityTorrentFile[],
): Promise<IdentityTorrentFile[]> {
  const files = downloaded.filter(
    (file) =>
      /\.(?:mkv|mp4|m4v|avi)$/iu.test(file.name) &&
      !isSampleOrExtraFile(file.name),
  );
  if (raw === null) return files;
  const { canonical } = DefaultAcquisitionIdentitySchema.parse(raw);
  if (canonical.kind === "movie") return selectMovieFeature(files);
  const { coordinates } = canonical;
  const unknown = files.filter((file) => {
    const resolved = resolveTvMemberCoordinates(file.name, coordinates);
    return (
      resolved.status === "protected" &&
      resolved.reason === "coordinate_unmapped"
    );
  });
  if (unknown.length === 0) return files;
  const specials = await db.mediaItem.findMany({
    where: {
      kind: "episode",
      seasonNumber: 0,
      parent: { parentId: coordinates.seriesId },
    },
    select: { title: true },
  });
  const titles = specials.map((special) => normalizeMediaTitle(special.title));
  return files.filter(
    (file) => !unknown.includes(file) || !namesOneOf(file.name, titles),
  );
}

/** Whether the words right after the episode number are one of these titles. */
function namesOneOf(name: string, titles: readonly string[]) {
  const after = /\bS\d{1,3}E\d{1,4}\b(?<rest>.+)$/iu.exec(
    nodePath.basename(name),
  )?.groups?.["rest"];
  if (after === undefined) return false;
  const words = `${normalizeMediaTitle(after)} `;
  return titles.some((title) => title !== "" && words.startsWith(`${title} `));
}
