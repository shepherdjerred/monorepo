import { DeliveryClientError } from "../../../packages/delivery/src/shared/client-error.ts";
import type { LatestRetainableArtifactQuery } from "../../../packages/delivery/src/shared/contract.ts";
import {
  CANONICAL_IMAGE_TARGETS,
  imageIdentity,
  qualifiedImage,
  type QualifiedImageInventory,
} from "../../../scripts/lib/image-pin-catalog.ts";
import {
  publicationOwners,
  type PublicationOwners,
} from "../../../packages/ops-model/src/delivery-catalog/publication-owners.ts";
import { createRetryingDeliveryFetch } from "../../../scripts/lib/delivery/retry-fetch.ts";
import { requireEnv } from "../../../scripts/lib/run.ts";
import { ensureAncestor } from "../selectors/ensure-ancestor.ts";
import type { BuildxCommandResult } from "./bake-retry.ts";

type LiveCatalogExecutor = (
  command: readonly string[],
) => Promise<BuildxCommandResult>;
type RetainableImageReader = (
  query: LatestRetainableArtifactQuery,
) => Promise<unknown>;

/** This main pipeline's number, the order-key bound for Delivery bases (B4). */
export function currentPipelineNumber(
  environment: Readonly<Record<string, string | undefined>> = Bun.env,
): number {
  const raw = environment["CI_PIPELINE_NUMBER"];
  if (
    raw === undefined ||
    !/^[1-9]\d*$/.test(raw) ||
    !Number.isSafeInteger(Number(raw))
  )
    throw new Error("CI_PIPELINE_NUMBER must be a positive safe integer");
  return Number(raw);
}

/**
 * Each image's comparison base: Delivery's newest pending or verified original
 * before this pipeline. A pipeline that starts before the previous one
 * qualifies still compares against, and retains, that pipeline's images (B2);
 * Delivery verifies the retaining build only after the original's build.
 * Images are looked up under their Delivery catalog owners.
 */
/** Cap parallel Delivery image lookups well below Delivery's 25-connection pg-pool. */
export const RETAINABLE_IMAGE_CONCURRENCY = 6;

async function readSingleRetainableImage(
  name: string,
  reader: RetainableImageReader,
  beforePipeline: number,
  owners: PublicationOwners,
) {
  const { serviceId, component, kind } = imageIdentity(name, owners);
  try {
    return [
      name,
      qualifiedImage(
        name,
        await reader({ serviceId, component, kind, beforePipeline }),
        owners,
      ),
    ] as const;
  } catch (error) {
    if (error instanceof DeliveryClientError && error.status === 404) return;
    throw error;
  }
}

export async function readRetainableImages(
  read?: RetainableImageReader,
  beforePipeline = currentPipelineNumber(),
  owners: PublicationOwners = publicationOwners(),
): Promise<QualifiedImageInventory> {
  let reader = read;
  if (reader === undefined) {
    const { createDeliveryClient } =
      await import("../../../packages/delivery/src/shared/client.ts");
    reader = createDeliveryClient({
      baseUrl: requireEnv("DELIVERY_URL"),
      headers: { Authorization: `Bearer ${requireEnv("DELIVERY_API_TOKEN")}` },
      fetch: createRetryingDeliveryFetch(),
    }).latestRetainableArtifact;
  }
  const activeTargets = CANONICAL_IMAGE_TARGETS.filter((name) =>
    owners.imageActive(name),
  );
  if (activeTargets.length === 0) return new Map();
  const entries = Array.from<
    Awaited<ReturnType<typeof readSingleRetainableImage>>
  >({ length: activeTargets.length });
  let nextIndex = 0;
  let failed = false;
  const workerCount = Math.min(
    RETAINABLE_IMAGE_CONCURRENCY,
    activeTargets.length,
  );
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (!failed && nextIndex < activeTargets.length) {
        const index = nextIndex;
        nextIndex += 1;
        const name = activeTargets[index];
        if (name !== undefined) {
          try {
            entries[index] = await readSingleRetainableImage(
              name,
              reader,
              beforePipeline,
              owners,
            );
          } catch (error: unknown) {
            failed = true;
            throw error;
          }
        }
      }
    }),
  );
  return new Map(entries.filter((entry) => entry !== undefined));
}

/** Only the extension's whole-successful-pipeline source may bound affected selection. */
export async function lastSuccessfulImageReleaseCommit(
  currentCommit: string,
  executor: LiveCatalogExecutor,
  environment: Readonly<Record<string, string | undefined>> = Bun.env,
): Promise<string | undefined> {
  const commit = environment["CI_LAST_IMAGE_RELEASE_COMMIT"];
  const pipeline = environment["CI_LAST_IMAGE_RELEASE_PIPELINE"];
  if (pipeline === undefined || pipeline.length === 0) return undefined;
  if (!/^[1-9]\d*$/.test(pipeline) || !Number.isSafeInteger(Number(pipeline)))
    throw new Error("Image release pipeline must be a positive safe integer");
  if (commit === undefined || commit.length === 0)
    throw new Error("Image release pipeline has no corresponding commit");
  const event = environment["CI_PIPELINE_EVENT"];
  return (await ensureAncestor(
    commit,
    currentCommit,
    executor,
    event === "push" || event === "manual",
  ))
    ? commit
    : undefined;
}

/**
 * Resolve the comparison base for `--affected`: prefer an explicit
 * `CI_CHANGED_BASE` (such as a `merge-train/*` parent SHA) when it is a valid
 * ancestor commit, falling back to `git merge-base origin/main HEAD`.
 */
export async function resolveAffectedImageBase(
  currentCommit: string,
  executor: LiveCatalogExecutor,
  environment: Readonly<Record<string, string | undefined>> = Bun.env,
): Promise<string | undefined> {
  const changedBase = environment["CI_CHANGED_BASE"]?.trim();
  if (
    changedBase !== undefined &&
    changedBase !== "" &&
    !changedBase.startsWith("-") &&
    (await ensureAncestor(changedBase, currentCommit, executor, false))
  ) {
    return changedBase;
  }
  const result = await executor(["git", "merge-base", "origin/main", "HEAD"]);
  return result.exitCode === 0 ? result.stdout.trim() : undefined;
}
