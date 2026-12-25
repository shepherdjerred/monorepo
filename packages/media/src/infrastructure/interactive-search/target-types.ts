import type { Prisma } from "#generated/prisma/client.ts";
import type { VariantDecisionCacheStore } from "#automation/variants/decision-prompts.ts";
import type { targetWhere } from "#infrastructure/editions/targets.ts";

export type MediaRowWithAncestry = {
  id: string;
  kind: string;
  title: string;
  year: number | null;
  titleDistinct: boolean | null;
  tmdbId: number | null;
  externalIds: unknown;
  runtimeMinutes: number | null;
  originalLanguage: string | null;
  seasonNumber: number | null;
  episodeNumber: number | null;
  parent: {
    id: string;
    kind: string;
    title: string;
    year: number | null;
    titleDistinct: boolean | null;
    tmdbId: number | null;
    externalIds: unknown;
    originalLanguage: string | null;
    parent: {
      id: string;
      kind: string;
      title: string;
      year: number | null;
      titleDistinct: boolean | null;
      tmdbId: number | null;
      externalIds: unknown;
      originalLanguage: string | null;
    } | null;
  } | null;
};

export type InteractiveTargetReader = {
  mediaItem: {
    findUnique: (args: {
      where: { id: string };
      include: { parent: { include: { parent: true } } };
    }) => PromiseLike<MediaRowWithAncestry | null>;
    findFirst: (args: {
      where: Prisma.MediaItemWhereInput;
      include: { parent: { include: { parent: true } } };
    }) => PromiseLike<MediaRowWithAncestry | null>;
    findMany: (args: { where: Prisma.MediaItemWhereInput }) => PromiseLike<
      {
        id: string;
        seasonNumber: number | null;
        episodeNumber: number | null;
        runtimeMinutes: number | null;
        externalIds: unknown;
      }[]
    >;
  };
  mediaIntent: {
    findUnique: (args: {
      where: ReturnType<typeof targetWhere>;
      include?: { profile: true };
      select?: { variant: true };
    }) => PromiseLike<{
      variant: string | null;
      profile?: { id: string; version: number } | null;
    } | null>;
  };
  qualityProfileDefault: {
    findUnique: (args: {
      where: { kind: string };
      include: { profile: true };
    }) => PromiseLike<{
      profile: { id: string; version: number };
    } | null>;
  };
  qualityProfileVersion: {
    findUnique: (args: {
      where: { profileId_version: { profileId: string; version: number } };
    }) => PromiseLike<{
      profileId: string;
      version: number;
      rules: unknown;
    } | null>;
  };
  mediaProvider: {
    findMany: (args: {
      where: { enabled: true; id: { in: string[] } };
      orderBy: { id: "asc" };
    }) => PromiseLike<
      { id: string; enabled: boolean; configuration: unknown }[]
    >;
  };
  releaseCandidate: {
    upsert: (args: {
      where: {
        providerId_providerReleaseId: {
          providerId: string;
          providerReleaseId: string;
        };
      };
      create: Prisma.ReleaseCandidateCreateInput;
      update: { evaluation: Prisma.InputJsonValue };
      select: { id: true };
    }) => PromiseLike<{ id: string }>;
  };
} & VariantDecisionCacheStore;
