export type ProductionBakeIdentity = {
  readonly version: string;
  readonly gitSha: string;
  readonly contractHash: string;
  readonly candidateId: string;
};

export function productionBakeEnvironment(
  base: Readonly<Record<string, string | undefined>>,
  identity: ProductionBakeIdentity,
): Readonly<Record<string, string | undefined>> {
  return {
    ...base,
    VERSION: identity.version,
    GIT_SHA: identity.gitSha,
    CANDIDATE_ID: identity.candidateId,
    CONTRACT_HASH: identity.contractHash,
    // AI-2338: Skip registry buildcache export; the persistent
    // buildkitd-cache-liskov local cache already retains intermediate layers,
    // while Bake keeps cache-from for cold-start fallback after a cache wipe.
    PUSH_CACHE: "false",
    PUSH_IMAGES: "true",
  };
}
