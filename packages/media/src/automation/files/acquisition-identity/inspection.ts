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

const EXTRA_DIRECTORY = /^(?:samples?|extras?|featurettes?|trailers?)$/iu;
const EXTRA_FILENAME =
  /(?:^|[._ -])(?:sample|extras|featurettes|trailer)(?:[._ -]|$)/iu;

/**
 * Excludes sample/extra videos without dropping a main feature whose parent
 * folder happens to mention both (for example `Movie and Sample/Movie.mkv`).
 */
export function isSampleOrExtraFile(relativePath: string): boolean {
  const segments = relativePath.split(/[\\/]+/u).filter(Boolean);
  const fileName = segments.pop() ?? "";
  return (
    segments.some((segment) => EXTRA_DIRECTORY.test(segment)) ||
    EXTRA_FILENAME.test(fileName)
  );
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
  if (canonical.kind === "movie") return files;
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
