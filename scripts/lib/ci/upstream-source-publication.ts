import { createDeliveryClient } from "@shepherdjerred/delivery/client";
import {
  parseVersionCatalog,
  type VersionCatalog,
} from "@shepherdjerred/version-catalog";
import type { ArtifactVersion } from "@shepherdjerred/delivery/contract";
import rawCatalog from "@shepherdjerred/version-catalog/catalog.json";
import { z } from "zod";
import { createRetryingDeliveryFetch } from "../delivery/retry-fetch.ts";
import { componentArtifactsForPublication } from "./delivery-upstream-artifacts.ts";
import { requireEnv } from "../run.ts";

/** Restrict the shared archive job to source entries; chart and image acquisition stays in registration. */
export function sourceOnlyCatalog(catalog: VersionCatalog): VersionCatalog {
  return {
    ...catalog,
    entries: catalog.entries.map((entry) =>
      entry.artifactType === "source" ? entry : { ...entry, component: false },
    ),
  };
}

export async function publishSourceComponents(
  catalog: VersionCatalog,
  acquire: (sourceCatalog: VersionCatalog) => Promise<ArtifactVersion[]>,
): Promise<ArtifactVersion[]> {
  return acquire(sourceOnlyCatalog(catalog));
}

/** Acquire upstream sources in the archive producer with its actual CI identity. */
export async function publishUpstreamSources(): Promise<void> {
  const artifacts = await publishSourceComponents(
    parseVersionCatalog(rawCatalog),
    async (sources) => {
      const client = createDeliveryClient({
        baseUrl: requireEnv("DELIVERY_URL"),
        headers: {
          Authorization: `Bearer ${requireEnv("DELIVERY_API_TOKEN")}`,
        },
        fetch: createRetryingDeliveryFetch(),
      });
      return componentArtifactsForPublication(
        client,
        sources,
        {
          repositoryId: z.coerce
            .number()
            .int()
            .positive()
            .parse(requireEnv("CI_REPO_ID")),
          pipelineNumber: z.coerce
            .number()
            .int()
            .positive()
            .parse(requireEnv("CI_PIPELINE_NUMBER")),
          sourceRevision: requireEnv("CI_COMMIT_SHA"),
        },
        {
          credentials: () => {
            throw new Error(
              "Source acquisition must not request chart credentials",
            );
          },
          githubToken: () => requireEnv("GITHUB_DOWNLOAD_TOKEN"),
        },
      );
    },
  );
  console.log(
    `Qualified ${String(artifacts.length)} upstream source artifact(s)`,
  );
}
