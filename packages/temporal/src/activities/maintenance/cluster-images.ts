import {
  bearer,
  fetchJson,
  type Fetch,
} from "@shepherdjerred/ops-clients/http.ts";
import { z } from "zod/v4";
import { createInClusterConnection } from "#activities/ops/renovate-delta/cluster-versions.ts";
import type { ClusterImageRef } from "#shared/reports/main-vuln-scan-report.ts";

const ContainerStatusSchema = z.object({
  name: z.string().optional(),
  image: z.string().optional(),
  imageID: z.string().optional(),
});

const RunningPodsPageSchema = z.object({
  metadata: z
    .object({ continue: z.string().optional() })
    .optional()
    .default({}),
  items: z.array(
    z.object({
      metadata: z
        .object({
          namespace: z.string(),
          labels: z.record(z.string(), z.string()).optional(),
        })
        .optional(),
      status: z
        .object({
          containerStatuses: z.array(ContainerStatusSchema).optional(),
          initContainerStatuses: z.array(ContainerStatusSchema).optional(),
        })
        .optional(),
    }),
  ),
});

const DIGEST_PATTERN = /^(sha256:[0-9a-f]{64})$/iu;
const IMAGE_ID_PREFIX_PATTERN = /^(?:docker-pullable|docker|containerd):\/\//iu;

function normalizeRepository(rawRepo: string): string {
  const cleaned = rawRepo.trim().replaceAll(/^\/+|\/+$/gu, "");
  if (cleaned === "") return "";
  const slashIndex = cleaned.indexOf("/");
  if (slashIndex === -1) {
    return `docker.io/library/${cleaned}`;
  }
  const firstSegment = cleaned.slice(0, slashIndex);
  if (
    firstSegment === "index.docker.io" ||
    firstSegment === "registry-1.docker.io"
  ) {
    const rest = cleaned.slice(slashIndex + 1);
    return rest.includes("/")
      ? `docker.io/${rest}`
      : `docker.io/library/${rest}`;
  }
  const isRegistry =
    firstSegment.includes(".") ||
    firstSegment.includes(":") ||
    firstSegment === "localhost";
  return isRegistry ? cleaned : `docker.io/${cleaned}`;
}

function stripTagAndDigest(image: string): string {
  const withoutDigest = image.split("@")[0] ?? "";
  const lastSlash = withoutDigest.lastIndexOf("/");
  const lastColon = withoutDigest.lastIndexOf(":");
  if (lastColon > lastSlash) {
    return withoutDigest.slice(0, lastColon);
  }
  return withoutDigest;
}

/**
 * Normalizes a Kubernetes `containerStatus.imageID` (with optional fallback
 * `containerStatus.image` for bare digest IDs) into a canonical
 * `registry/repo@sha256:<64-hex>` reference.
 */
export function normalizeClusterImageRef(
  imageID: string,
  fallbackImage?: string,
): ClusterImageRef | undefined {
  const stripped = imageID.trim().replace(IMAGE_ID_PREFIX_PATTERN, "");
  if (stripped === "") return undefined;

  let rawRepo: string;
  let rawDigest: string;

  const atIndex = stripped.lastIndexOf("@");
  if (atIndex !== -1) {
    rawRepo = stripped.slice(0, atIndex);
    rawDigest = stripped.slice(atIndex + 1);
  } else if (fallbackImage !== undefined && DIGEST_PATTERN.test(stripped)) {
    rawRepo = stripTagAndDigest(fallbackImage.trim());
    rawDigest = stripped;
  } else {
    return undefined;
  }

  const digestMatch = DIGEST_PATTERN.exec(rawDigest);
  if (digestMatch?.[1] === undefined) {
    return undefined;
  }
  const digest = digestMatch[1].toLowerCase();
  const repository = normalizeRepository(stripTagAndDigest(rawRepo));
  if (repository === "") {
    return undefined;
  }

  return {
    imageRef: `${repository}@${digest}`,
    repository,
    digest,
    isFirstParty: repository.startsWith("docker.io/shepherdjerred/"),
  };
}

function collectPodImages(
  pod: z.infer<typeof RunningPodsPageSchema>["items"][number],
  byDigest: Map<string, ClusterImageRef>,
): void {
  const statuses = [
    ...(pod.status?.containerStatuses ?? []),
    ...(pod.status?.initContainerStatuses ?? []),
  ];
  for (const status of statuses) {
    if (status.imageID === undefined) continue;
    const normalized = normalizeClusterImageRef(status.imageID, status.image);
    if (normalized === undefined) continue;
    const ref = byDigest.get(normalized.digest) ?? normalized;
    if (pod.metadata !== undefined && status.name !== undefined) {
      const app =
        pod.metadata.labels?.["app.kubernetes.io/name"] ??
        pod.metadata.labels?.["app"];
      const workload = [pod.metadata.namespace, app, status.name]
        .filter(Boolean)
        .join("/");
      ref.workloads = [...new Set([...(ref.workloads ?? []), workload])].sort();
    }
    byDigest.set(normalized.digest, ref);
  }
}

export function extractClusterImagesFromPages(
  pages: readonly z.infer<typeof RunningPodsPageSchema>[],
): ClusterImageRef[] {
  const byDigest = new Map<string, ClusterImageRef>();
  for (const page of pages) {
    for (const pod of page.items) {
      collectPodImages(pod, byDigest);
    }
  }
  return [...byDigest.values()].sort(
    (left, right) =>
      left.repository.localeCompare(right.repository) ||
      left.digest.localeCompare(right.digest),
  );
}

export type ListRunningClusterImagesDependencies = {
  readonly baseUrl: string;
  readonly token: () => Promise<string>;
  readonly fetchImpl?: Fetch;
};

export async function listRunningClusterImagesFromApi(
  deps: ListRunningClusterImagesDependencies,
): Promise<ClusterImageRef[]> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const pages: z.infer<typeof RunningPodsPageSchema>[] = [];
  let cursor: string | undefined;
  do {
    const url = new URL("/api/v1/pods", deps.baseUrl);
    url.searchParams.set("limit", "500");
    url.searchParams.set("fieldSelector", "status.phase=Running");
    if (cursor !== undefined) {
      url.searchParams.set("continue", cursor);
    }
    const page = await fetchJson(
      fetchImpl,
      {
        upstream: "kubernetes",
        url,
        init: {
          headers: {
            accept: "application/json",
            ...bearer(await deps.token()),
          },
        },
      },
      RunningPodsPageSchema,
    );
    pages.push(page);
    const next = page.metadata.continue;
    cursor = next === undefined || next === "" ? undefined : next;
  } while (cursor !== undefined);
  return extractClusterImagesFromPages(pages);
}

function resolveInClusterApi(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): ListRunningClusterImagesDependencies | undefined {
  return createInClusterConnection(env)?.rawApi;
}

/**
 * Lists all unique container image digests currently running in the cluster.
 * Runs on `TASK_QUEUES.INFRA`, which holds the read-only cluster service account.
 */
export async function listRunningClusterImages(
  deps?: ListRunningClusterImagesDependencies,
): Promise<ClusterImageRef[]> {
  const api = deps ?? resolveInClusterApi();
  if (api === undefined) {
    return [];
  }
  return listRunningClusterImagesFromApi(api);
}

export const clusterImageActivities = {
  async listRunningClusterImages(): Promise<ClusterImageRef[]> {
    return listRunningClusterImages();
  },
};

export type ClusterImageActivities = typeof clusterImageActivities;
