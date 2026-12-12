import {
  componentEntries,
  VersionCatalogSchema,
  type VersionCatalogEntry,
} from "@shepherdjerred/version-catalog";
import { DeliveryError } from "#domain/error.ts";
import { boundedBody } from "#infrastructure/artifact-stores/oci-registry.ts";
import { exactMainPushPipeline } from "#infrastructure/qualification.ts";

type Transport = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

/** The main pipeline that performs an acquisition, and the commit it checked out (B3). */
export type AcquiringRevision = {
  sourceRevision: string;
  pipeline: { repositoryId: number; pipelineNumber: number };
};

/** The version catalog's component entries at an acquisition's own main revision. */
export type RevisionCatalogReader = (
  revision: AcquiringRevision,
) => Promise<readonly VersionCatalogEntry[]>;

const CATALOG_PATH = "packages/version-catalog/src/catalog.json";
const MAX_CATALOG_BYTES = 1024 * 1024;
/** Commits are immutable, so a commit's catalog is read once; a pipeline acquires several. */
const CACHED_REVISIONS = 16;

function refuse(reason: string): never {
  throw new DeliveryError("INVALID", reason);
}

async function readCatalog(
  revision: string,
  transport: Transport,
): Promise<readonly VersionCatalogEntry[]> {
  let response: Response;
  try {
    response = await transport(
      `https://raw.githubusercontent.com/shepherdjerred/monorepo/${revision}/${CATALOG_PATH}`,
      { redirect: "error", signal: AbortSignal.timeout(15_000) },
    );
  } catch (error) {
    throw new DeliveryError(
      "PAUSED",
      `Version catalog at ${revision} unavailable (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  if (response.status === 404) {
    await response.body?.cancel();
    refuse(`Main revision ${revision} has no version catalog`);
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new DeliveryError(
      "PAUSED",
      `Version catalog at ${revision} unavailable (${String(response.status)})`,
    );
  }
  let body: Uint8Array;
  try {
    body = await boundedBody(response, MAX_CATALOG_BYTES, "Version catalog");
  } catch (error) {
    // The size refusal is the server's own; a stream cut short is an outage.
    if (error instanceof DeliveryError) throw error;
    throw new DeliveryError(
      "PAUSED",
      `Version catalog at ${revision} unavailable (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  const text = new TextDecoder().decode(body);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    refuse(`The version catalog at ${revision} is not valid JSON`);
  }
  const catalog = VersionCatalogSchema.safeParse(raw);
  // A catalog schema change reaches acquisitions only once a server that
  // parses it is live; a new entry in the existing schema needs nothing.
  if (!catalog.success)
    refuse(
      `The version catalog at ${revision} does not satisfy this server's catalog contract`,
    );
  return componentEntries(catalog.data);
}

/**
 * Reviews an acquisition against the version catalog its own main revision
 * commits to, rather than the copy bundled into this image, which lags main:
 * a commit that adds a component and its acquiring service would otherwise be
 * refused by the server its own pipeline is about to replace (AI-396).
 *
 * The caller names only its pipeline. Woodpecker must report that pipeline as
 * the exact main push of `sourceRevision`, and the catalog is read at that
 * commit from the fixed repository path, so the allowlist is still the
 * catalog as reviewed onto main.
 */
export function createRevisionCatalogReader(options: {
  ciOrigin: string;
  repositoryId: number;
  ciToken: string | undefined;
  fetch?: Transport;
}): RevisionCatalogReader {
  const transport = options.fetch ?? fetch;
  const cache = new Map<string, readonly VersionCatalogEntry[]>();
  return async ({ sourceRevision, pipeline }) => {
    if (options.ciToken === undefined)
      throw new DeliveryError(
        "PAUSED",
        "CI qualification credentials are not configured",
      );
    if (pipeline.repositoryId !== options.repositoryId)
      refuse(
        "Acquisition pipeline must belong to the configured CI repository",
      );
    if (!/^[a-f0-9]{40}$/u.test(sourceRevision))
      refuse("Acquisition source revision must be an exact commit");
    await exactMainPushPipeline(
      { origin: options.ciOrigin, token: options.ciToken, fetch: transport },
      pipeline,
      sourceRevision,
    );
    const hit = cache.get(sourceRevision);
    if (hit !== undefined) return hit;
    // Only a read that succeeded is kept; an outage is retried.
    const entries = await readCatalog(sourceRevision, transport);
    cache.set(sourceRevision, entries);
    for (const oldest of cache.keys()) {
      if (cache.size <= CACHED_REVISIONS) break;
      cache.delete(oldest);
    }
    return entries;
  };
}
