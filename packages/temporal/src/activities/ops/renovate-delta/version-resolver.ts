import type { RenovateUpdateType } from "@shepherdjerred/ops-model/facets.ts";

export type RepoPinEntry = {
  readonly pinnedVersion: string;
  readonly consumers: readonly string[];
  readonly aliases: readonly string[];
  readonly datasource?: string | undefined;
  readonly registryUrl?: string | undefined;
  readonly upstreamGithubRepo?: string | undefined;
  readonly overrideNotes?: string | undefined;
  readonly overrideUrl?: string | undefined;
};

export type ResolvedRenovateCandidate = {
  readonly packageName: string;
  readonly sourceKey?: string | undefined;
  readonly intermediateVersions?: readonly string[] | undefined;
  readonly lookupName?: string | undefined;
  readonly sourceUrl?: string | undefined;
  readonly changelogUrl?: string | undefined;
  readonly currentDigest?: string | null | undefined;
  readonly targetDigest?: string | null | undefined;
  readonly targetVersion: string;
  readonly runningVersion: string | null;
  readonly pinnedVersion: string | null;
  readonly effectiveFromVersion: string | null;
  readonly consumers: readonly string[];
  readonly ecosystem: string;
  readonly updateType: RenovateUpdateType;
  readonly repoPin?: RepoPinEntry | undefined;
  readonly cacheKey: string;
};
