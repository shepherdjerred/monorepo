import type { ReleaseAttributes } from "#shared/contract.ts";
import { PublicReleaseAttributesSchema } from "#shared/api.ts";
import { projectResolvedCatalog } from "#domain/resolved-evidence.ts";
import { playbackProperties } from "#infrastructure/quality-guide/legacy-probe.ts";
import { z } from "zod";

type Metadata = {
  runtimeMinutes: number | null;
  originalLanguage: string | null;
  parent: {
    originalLanguage: string | null;
    parent?: { originalLanguage: string | null } | null;
  } | null;
};

/** Selection and final file guards must measure the same current default cohort. */
export function currentDefaultCoverageQuery(mediaId: string) {
  return {
    where: { mediaId, edition: "default", current: true },
    include: {
      asset: {
        include: {
          coverage: {
            where: { current: true },
            include: {
              media: { include: { parent: { include: { parent: true } } } },
            },
          },
        },
      },
    },
  } as const;
}

export function currentMeasuredQuality(
  attributes: ReleaseAttributes,
  media: readonly Metadata[],
): ReleaseAttributes {
  if (attributes.resolvedEvidence === undefined) return attributes;
  const languages = media.map(
    (item) =>
      item.originalLanguage ??
      item.parent?.originalLanguage ??
      item.parent?.parent?.originalLanguage ??
      null,
  );
  const originalLanguage = languages[0];
  return {
    ...attributes,
    resolvedEvidence: projectResolvedCatalog(attributes.resolvedEvidence, {
      runtimeMinutes:
        media.length > 0 && media.every((item) => item.runtimeMinutes !== null)
          ? media.reduce((sum, item) => sum + (item.runtimeMinutes ?? 0), 0)
          : null,
      originalLanguage:
        originalLanguage !== undefined &&
        languages.every((language) => language === originalLanguage)
          ? originalLanguage
          : null,
    }),
  };
}

type CurrentReleaseReader = Parameters<typeof playbackProperties>[0] & {
  assetCoverage: {
    findFirst: (
      args: ReturnType<typeof currentDefaultCoverageQuery>,
    ) => PromiseLike<{
      asset: Parameters<typeof playbackProperties>[1] & {
        coverage: {
          media: Parameters<typeof currentMeasuredQuality>[1][number];
        }[];
      };
    } | null>;
  };
  releaseCandidate: {
    findUniqueOrThrow: (args: { where: { id: string } }) => PromiseLike<{
      id: string;
      providerId: string;
      title: string;
      attributes: unknown;
    }>;
  };
};

export async function currentRelease(
  context: { db: CurrentReleaseReader },
  mediaId: string,
  options?: { allowMissingProvenance?: boolean },
): Promise<ReleaseAttributes | null> {
  const coverage = await context.db.assetCoverage.findFirst(
    currentDefaultCoverageQuery(mediaId),
  );
  if (coverage === null) return null;
  const properties = await playbackProperties(context.db, coverage.asset);
  const measured = PublicReleaseAttributesSchema.extend({
    id: z.string(),
    providerId: z.string(),
    title: z.string(),
  }).safeParse(properties);
  if (measured.success)
    return currentMeasuredQuality(
      measured.data,
      coverage.asset.coverage.map((item) => item.media),
    );
  const provenance = z
    .object({ releaseId: z.string().optional() })
    .parse(properties);
  if (provenance.releaseId === undefined) {
    if (options?.allowMissingProvenance === true) return null;
    throw new Error("Current asset lacks release provenance");
  }
  const release = await context.db.releaseCandidate.findUniqueOrThrow({
    where: { id: provenance.releaseId },
  });
  return {
    id: release.id,
    providerId: release.providerId,
    title: release.title,
    ...PublicReleaseAttributesSchema.parse(release.attributes),
  };
}
