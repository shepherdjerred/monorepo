import { createHash } from "node:crypto";
import { DeliveryClientError } from "@shepherdjerred/delivery/client";
import type {
  AcquireUpstreamArtifact,
  ArtifactVersion,
} from "@shepherdjerred/delivery/contract";
import {
  CATALOG_CORE,
  type CatalogCore,
} from "@shepherdjerred/ops-model/delivery-catalog/core.ts";
import {
  catalogComponentName,
  componentEntries,
  githubSource,
  ociChart,
  upstreamName,
  type VersionCatalog,
  type VersionCatalogEntry,
} from "@shepherdjerred/version-catalog";
import {
  acquireUpstreamChart,
  helmRepositoryUrl,
} from "./upstream-delivery-chart.ts";
import {
  prepareSource,
  publishSource,
  exactQualifiedSource,
} from "./delivery-upstream-source.ts";
import type {
  ComponentArtifactOptions,
  UpstreamClient,
  UpstreamIntent,
} from "../delivery/upstream-types.ts";

/**
 * Non-bootstrap HTTPS Helm charts mirrored into Charts
 * (`charts.tailnet-1a49.ts.net`) during Delivery acquisition. Bootstrap charts
 * (`connect`, `tailscale-operator`, `openebs`) stay off the mirror to avoid
 * circular bootstrap dependencies; OCI charts (`argo-cd`, `kueue`, etc.) are
 * verified directly by their OCI manifest digest.
 */
export const MIRRORED_CHARTS: ReadonlySet<string> = new Set([
  "minecraft",
  "postgres-operator",
  "seaweedfs",
  "velero",
  "intel-device-plugins-operator",
  "intel-device-plugins-gpu",
]);

export type UpstreamProducer = {
  repositoryId: number;
  pipelineNumber: number;
  sourceRevision: string;
};

type ResolvedUpstreamIntent = UpstreamIntent & {
  /** Committed archive SHA-256 for HTTPS-only Helm charts, verified fail-closed. */
  expectedChartDigest?: string;
  /** Committed 40-char Git commit SHA for pinned GitHub sources (`tag@<sha>`). */
  expectedSourceCommit?: string;
};

/** One intent per active catalog service that acquires the entry's component (S4). */
function catalogIntents(
  entry: VersionCatalogEntry,
  core: CatalogCore,
): ResolvedUpstreamIntent[] {
  const component = catalogComponentName(entry);
  const declaring = core.services.filter((service) =>
    service.components.some(
      (candidate) =>
        candidate.name === component && candidate.producer === "acquisition",
    ),
  );
  if (declaring.length === 0)
    throw new Error(`Component ${component} has no acquiring catalog service`);
  const owners = declaring.filter((service) => service.lifecycle === "active");
  if (owners.length === 0) return [];
  const identity =
    entry.artifactType === "helm-chart"
      ? chartIdentity(entry)
      : entry.artifactType === "source"
        ? sourceIdentity(entry)
        : imageIdentity(entry);
  return owners.map((owner) => ({
    ...identity,
    component,
    serviceId: owner.id,
  }));
}

function chartIdentity(
  entry: VersionCatalogEntry,
): Omit<ResolvedUpstreamIntent, "serviceId"> {
  if (!entry.management.managed || entry.management.registryUrl === undefined)
    throw new Error(`Component chart ${entry.name} has no registryUrl`);
  // An OCI chart is pinned and verified by its manifest digest, like an
  // image, at `upstreamName` in its registry; it has no Helm index.
  if (ociChart(entry))
    return {
      ...registryIdentity(entry),
      component: `chart:${entry.name}`,
      kind: "chart",
    };
  return {
    component: `chart:${entry.name}`,
    kind: "chart",
    name: entry.name,
    version: entry.value,
    repository: helmRepositoryUrl(entry.management.registryUrl),
    ...(entry.digest === undefined
      ? {}
      : { expectedChartDigest: entry.digest }),
  };
}

/**
 * Where a registry-hosted entry (an image or an OCI chart) is pulled from and
 * verified at: `upstreamName` in its registry, pinned `tag@sha256:digest`. An
 * aliased entry (`itzg/minecraft-server-java8`) keeps its catalog name as its
 * component.
 */
function registryIdentity(
  entry: VersionCatalogEntry,
): Omit<UpstreamIntent, "serviceId" | "component" | "kind"> {
  if (!entry.management.managed || entry.management.registryUrl === undefined)
    throw new Error(`Component ${entry.name} has no registryUrl`);
  const pinned = /^([^@\s]+)@(sha256:[a-f0-9]{64})$/u.exec(entry.value);
  if (pinned?.[1] === undefined || pinned[2] === undefined)
    throw new Error(`Component ${entry.name} must pin tag@sha256:digest`);
  return {
    name: upstreamName(entry),
    version: pinned[1],
    repository: entry.management.registryUrl,
    digest: pinned[2],
  };
}

/** A GitHub source entry is its repository at the tag (and optional 40-char commit SHA) the catalog pins. */
function sourceIdentity(
  entry: VersionCatalogEntry,
): Omit<ResolvedUpstreamIntent, "serviceId"> {
  if (!githubSource(entry))
    throw new Error(`Component ${entry.name} is not a GitHub source`);
  const pinned = /^([^@\s]+)@([a-f0-9]{40})$/u.exec(entry.value);
  if (pinned === null && entry.value.includes("@"))
    throw new Error(
      `GitHub source ${entry.name} has invalid commit pin: ${entry.value}`,
    );
  const tag = pinned?.[1] ?? entry.value;
  return {
    component: catalogComponentName(entry),
    kind: "archive",
    name: entry.name,
    version: tag,
    repository: `https://github.com/${entry.name}`,
    ...(pinned?.[2] === undefined ? {} : { expectedSourceCommit: pinned[2] }),
  };
}

async function prepareVerifiedSource(
  intent: ResolvedUpstreamIntent,
  options: ComponentArtifactOptions,
): Promise<Awaited<ReturnType<typeof prepareSource>>> {
  const source = await prepareSource(intent, options);
  if (
    intent.expectedSourceCommit !== undefined &&
    source.artifact.version !== intent.expectedSourceCommit
  )
    throw new Error(
      `GitHub source ${intent.name}@${intent.version} resolved to ${source.artifact.version}, expected pinned ${intent.expectedSourceCommit}`,
    );
  return source;
}

function imageIdentity(
  entry: VersionCatalogEntry,
): Omit<UpstreamIntent, "serviceId"> {
  return {
    ...registryIdentity(entry),
    component: `image:${entry.name}`,
    kind: "image",
  };
}

function matchesPinnedIdentity(
  original: ArtifactVersion,
  intent: ResolvedUpstreamIntent,
): boolean {
  const pinned =
    intent.kind === "archive" && original.origin.kind === "upstream"
      ? original.origin.version
      : original.version;
  const expectedDigest = intent.digest ?? intent.expectedChartDigest;
  if (pinned !== intent.version) return false;
  if (expectedDigest !== undefined && original.digest !== expectedDigest)
    return false;
  return (
    intent.expectedSourceCommit === undefined ||
    original.version === intent.expectedSourceCommit
  );
}

/** Reuse the original qualified pin; upstream availability is needed only for a new acquisition. */
async function retained(
  client: UpstreamClient,
  intent: ResolvedUpstreamIntent,
): Promise<ArtifactVersion | undefined> {
  let original: ArtifactVersion;
  try {
    original = await client.latestQualifiedArtifact({
      serviceId: intent.serviceId,
      component: intent.component,
      kind: intent.kind,
    });
  } catch (error) {
    if (error instanceof DeliveryClientError && error.status === 404)
      return undefined;
    throw error;
  }
  if (!matchesPinnedIdentity(original, intent)) return undefined;
  if (
    original.origin.kind === "upstream" &&
    original.origin.name === intent.name &&
    original.origin.version === intent.version &&
    original.origin.checksum === original.digest
  ) {
    if (original.origin.repository === intent.repository) return original;
    // A committed archive checksum lets us verify a moved Helm chart from
    // scratch. Never relabel the qualified artifact from its old repository.
    if (intent.expectedChartDigest !== undefined) return undefined;
  }
  throw new Error(
    `Qualified ${intent.component} must retain its reviewed original upstream identity`,
  );
}

async function acquiredArtifact(
  intent: ResolvedUpstreamIntent,
  options: ComponentArtifactOptions,
): Promise<AcquireUpstreamArtifact["artifact"]> {
  if (intent.kind === "archive") {
    const source = await prepareVerifiedSource(intent, options);
    await publishSource(source, options);
    return source.artifact;
  }
  // A Helm-index chart learns its digest from the index; a registry-hosted
  // entry (an image or an OCI chart) is already pinned.
  if (intent.kind === "chart" && intent.digest === undefined) {
    const upstream = await (options.mirror ?? acquireUpstreamChart)(
      {
        name: intent.name,
        version: intent.version,
        repository: intent.repository,
        ...(intent.expectedChartDigest === undefined
          ? {}
          : { expectedDigest: intent.expectedChartDigest }),
      },
      {
        mirror: MIRRORED_CHARTS.has(intent.name),
        credentials: options.credentials,
        ...(options.transport === undefined
          ? {}
          : { transport: options.transport }),
      },
    );
    return {
      id: `upstream/${intent.name}/${intent.version}/${upstream.digest.slice(7)}`,
      component: intent.component,
      kind: "chart",
      uri: upstream.uri,
      digest: upstream.digest,
      version: intent.version,
      origin: upstream.origin,
    };
  }
  if (intent.digest === undefined)
    throw new Error(`Upstream image ${intent.name} has no pinned digest`);
  // The registry resolves the tag server-side; no bytes are needed here.
  // Helm pulls an OCI chart by the `oci://` scheme.
  const location = `${new URL(intent.repository).host}/${intent.name}`;
  return {
    id: `upstream/${intent.name}/${intent.version}/${intent.digest.slice(7)}`,
    component: intent.component,
    kind: intent.kind,
    uri: intent.kind === "chart" ? `oci://${location}` : location,
    digest: intent.digest,
    version: intent.version,
    origin: {
      kind: "upstream",
      repository: intent.repository,
      name: intent.name,
      version: intent.version,
      checksum: intent.digest,
    },
  };
}

/**
 * One qualified-or-acquired artifact per `component: true` catalog entry, in
 * catalog order. An acquisition runs inside this main pipeline and carries its
 * order key (B3/B4); a result that is not verified publishes nothing.
 */
export async function componentArtifactsForPublication(
  client: UpstreamClient,
  catalog: VersionCatalog,
  producer: UpstreamProducer,
  options: ComponentArtifactOptions,
): Promise<ArtifactVersion[]> {
  const core = options.core ?? CATALOG_CORE;
  const artifacts: ArtifactVersion[] = [];
  for (const entry of componentEntries(catalog)) {
    const intents = catalogIntents(entry, core);
    artifacts.push(
      ...(await componentArtifacts(client, producer, options, intents)),
    );
  }
  return artifacts;
}

async function componentArtifacts(
  client: UpstreamClient,
  producer: UpstreamProducer,
  options: ComponentArtifactOptions,
  intents: readonly ResolvedUpstreamIntent[],
): Promise<ArtifactVersion[]> {
  const artifacts: ArtifactVersion[] = [];
  let acquired: AcquireUpstreamArtifact["artifact"] | undefined;
  let source: Awaited<ReturnType<typeof prepareSource>> | undefined;
  for (const intent of intents) {
    const original = await retained(client, intent);
    if (original !== undefined) {
      artifacts.push(original);
      continue;
    }
    if (
      intent.kind === "archive" &&
      client.findQualifiedArtifact !== undefined
    ) {
      source ??= await prepareVerifiedSource(intent, options);
      const exact = await exactQualifiedSource(client, intent, source);
      if (exact !== undefined) {
        artifacts.push(exact);
        continue;
      }
      if (acquired === undefined) {
        await publishSource(source, options);
        acquired = source.artifact;
      }
    }
    acquired ??= await acquiredArtifact(intent, options);
    artifacts.push(
      await registerAcquisition(client, producer, {
        intent,
        acquired,
      }),
    );
  }
  return artifacts;
}

/**
 * The acquiring service's artifact id: its catalog component, not the
 * registry path, which for a Talos factory installer carries a 64-hex
 * schematic and overflows Delivery's 160-character identifier. An existing
 * original of the same origin keeps its id; this names only new rows.
 */
export function acquisitionArtifactId(
  intent: Pick<UpstreamIntent, "serviceId" | "component" | "version">,
  digest: string,
  pinnedChartRepository?: string,
): string {
  const component = intent.component.slice(intent.component.indexOf(":") + 1);
  // Different repositories can attest identical chart bytes. Give each
  // origin its own immutable row without growing the identifier.
  const suffix =
    pinnedChartRepository === undefined
      ? digest.slice("sha256:".length)
      : createHash("sha256")
          .update(JSON.stringify([pinnedChartRepository, digest]))
          .digest("hex");
  return `upstream/${intent.serviceId}/${component}/${intent.version}/${suffix}`;
}

async function registerAcquisition(
  client: UpstreamClient,
  producer: UpstreamProducer,
  {
    intent,
    acquired,
  }: {
    intent: ResolvedUpstreamIntent;
    acquired: AcquireUpstreamArtifact["artifact"];
  },
): Promise<ArtifactVersion> {
  const pipeline = `ci/${String(producer.repositoryId)}/${String(producer.pipelineNumber)}`;
  const request: AcquireUpstreamArtifact = {
    requestId: `${pipeline}/acquire/${intent.serviceId}/${intent.name}/${intent.version}`,
    serviceId: intent.serviceId,
    sourceRevision: producer.sourceRevision,
    pipeline: {
      repositoryId: producer.repositoryId,
      pipelineNumber: producer.pipelineNumber,
    },
    artifact: {
      ...acquired,
      id: acquisitionArtifactId(
        intent,
        acquired.digest,
        intent.expectedChartDigest === undefined
          ? undefined
          : intent.repository,
      ),
      component: intent.component,
    },
  };
  const result = await client.acquireUpstreamArtifact(request);
  if (result.status !== "verified")
    throw new Error(
      `Upstream ${intent.component} acquisition is ${result.status}; no eligible CI reference was published`,
    );
  return result.artifact;
}
