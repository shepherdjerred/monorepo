import { expandTargets, parseImageSelection } from "../migration-core.ts";
import {
  CANONICAL_IMAGE_TARGETS,
  imageIdentity,
  type QualifiedImageInventory,
} from "../../../scripts/lib/image-pin-catalog.ts";
import type { PublicationOwners } from "../../../packages/ops-model/src/delivery-catalog/publication-owners.ts";
import { includeMissingQualifiedImages } from "../selectors/select-image-targets-pins.ts";
import type { BuildxCommandResult } from "./bake-retry.ts";

export type PruningCommandExecutor = (
  command: readonly string[],
  environment?: Readonly<Record<string, string | undefined>>,
  stdin?: string,
) => Promise<BuildxCommandResult>;

export type PruneUnaffectedTargetsOptions = {
  readonly targets: readonly string[];
  readonly base: string;
  readonly commit: string;
  readonly originals: QualifiedImageInventory;
  readonly owners?: PublicationOwners;
};

const commitShaPattern = /^[a-f\d]{40}$/;

async function isRevisionStrictlyBetween(
  base: string,
  revision: string,
  commit: string,
  executor: PruningCommandExecutor,
): Promise<boolean> {
  for (const command of [
    ["git", "cat-file", "-e", `${revision}^{commit}`],
    ["git", "merge-base", "--is-ancestor", revision, commit],
    ["git", "merge-base", "--is-ancestor", base, revision],
  ]) {
    const result = await executor(command);
    if (result.exitCode !== 0) return false;
  }
  return true;
}

function matchesCanonicalIdentity(
  target: string,
  originals: QualifiedImageInventory,
  owners?: PublicationOwners,
): string | undefined {
  if (!CANONICAL_IMAGE_TARGETS.includes(target)) return undefined;
  const artifact = originals.get(target);
  if (artifact === undefined) return undefined;
  const identity = imageIdentity(target, owners);
  return artifact.serviceId === identity.serviceId &&
    artifact.component === identity.component &&
    artifact.kind === identity.kind &&
    artifact.uri === identity.uri &&
    artifact.origin.kind === "first-party"
    ? artifact.sourceRevision
    : undefined;
}

function candidateTargetsByRevision(
  options: PruneUnaffectedTargetsOptions,
): Map<string, string[]> {
  const { targets, base, commit, originals, owners } = options;
  const byRevision = new Map<string, string[]>();
  for (const target of targets) {
    const revision = matchesCanonicalIdentity(target, originals, owners);
    if (
      revision === undefined ||
      revision === base ||
      revision === commit ||
      !commitShaPattern.test(revision)
    ) {
      continue;
    }
    const existing = byRevision.get(revision);
    byRevision.set(
      revision,
      existing === undefined ? [target] : [...existing, target],
    );
  }
  return byRevision;
}

async function targetsSelectedSince(
  revision: string,
  executor: PruningCommandExecutor,
): Promise<ReadonlySet<string> | undefined> {
  const selection = await executor([
    "bun",
    "--no-install",
    "ci/scripts/selectors/select-image-targets.ts",
    "--base",
    revision,
  ]);
  if (selection.exitCode !== 0) return undefined;
  const parsed = parseImageSelection(selection.stdout);
  return parsed.fallbackReason === "" ? new Set(parsed.targets) : undefined;
}

async function prunedTargetsForRevision(
  options: {
    readonly base: string;
    readonly revision: string;
    readonly commit: string;
    readonly groupTargets: readonly string[];
  },
  executor: PruningCommandExecutor,
): Promise<string[]> {
  const { base, revision, commit, groupTargets } = options;
  try {
    const strictlyNewer = await isRevisionStrictlyBetween(
      base,
      revision,
      commit,
      executor,
    );
    if (!strictlyNewer) {
      console.log(
        `keeping ${groupTargets.join(", ")}: artifact revision ${revision} is not strictly between ${base} and ${commit}`,
      );
      return [];
    }
    const affectedSinceRevision = await targetsSelectedSince(
      revision,
      executor,
    );
    if (affectedSinceRevision === undefined) {
      console.log(
        `keeping ${groupTargets.join(", ")}: image selector failed for artifact revision ${revision}`,
      );
      return [];
    }
    const pruned: string[] = [];
    for (const target of groupTargets) {
      if (!affectedSinceRevision.has(target)) {
        pruned.push(target);
        console.log(
          `pruning ${target}: retainable artifact at ${revision} is newer than ${base} and unaffected in ${revision}..HEAD`,
        );
      }
    }
    return pruned;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.log(
      `keeping ${groupTargets.join(", ")}: failed checking artifact revision ${revision} (${message})`,
    );
    return [];
  }
}

/**
 * Prune targets whose retainable artifact is already strictly newer than the
 * global release base and whose inputs did not change between that artifact's
 * source revision and HEAD. Fails closed on every git or selector error.
 */
export async function pruneUnaffectedTargets(
  options: PruneUnaffectedTargetsOptions,
  executor: PruningCommandExecutor,
): Promise<string[]> {
  const candidatesByRevision = candidateTargetsByRevision(options);
  if (candidatesByRevision.size === 0) return [...options.targets];

  const pruned = new Set<string>();
  for (const [revision, groupTargets] of candidatesByRevision) {
    for (const target of await prunedTargetsForRevision(
      {
        base: options.base,
        revision,
        commit: options.commit,
        groupTargets,
      },
      executor,
    )) {
      pruned.add(target);
    }
  }
  return options.targets.filter((target) => !pruned.has(target));
}

export async function pruneSelectedTargets(
  parsed: { readonly targets: string[]; readonly fallbackReason: string },
  options: {
    readonly affected: boolean;
    readonly push: boolean;
    readonly base: string;
    readonly commit: string;
    readonly originals?: QualifiedImageInventory;
    readonly owners?: PublicationOwners;
  },
  executor: PruningCommandExecutor,
): Promise<{ readonly targets: string[]; readonly fallbackReason: string }> {
  if (
    !options.push ||
    options.affected ||
    parsed.fallbackReason !== "" ||
    options.originals === undefined ||
    options.originals.size === 0 ||
    parsed.targets.length === 0
  ) {
    return parsed;
  }
  const targets = await pruneUnaffectedTargets(
    {
      targets: parsed.targets,
      base: options.base,
      commit: options.commit,
      originals: options.originals,
      ...(options.owners === undefined ? {} : { owners: options.owners }),
    },
    executor,
  );
  return { targets, fallbackReason: "" };
}

/** Push only recipes whose catalog owners admit new builds. */
export function publicationTargets(
  selected: readonly string[],
  originals: QualifiedImageInventory,
  owners: PublicationOwners,
): string[] {
  const eligible = CANONICAL_IMAGE_TARGETS.filter((name) =>
    owners.imageActive(name),
  );
  return expandTargets(
    includeMissingQualifiedImages(selected, originals, eligible),
  ).filter((name) => owners.imageActive(name));
}
