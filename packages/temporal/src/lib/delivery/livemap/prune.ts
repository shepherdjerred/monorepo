import { z } from "zod";
import { canonicalJson } from "homelab/scripts/canonical-json.ts";
import {
  retiredRouteSyncPrunes,
  type RetiredRouteRelease,
  type RetiredRouteRule,
} from "#lib/delivery/retired-route-prune.ts";
import {
  ManagedResourcesSchema,
  parseObject,
} from "homelab/scripts/argocd/argocd-apply-safety.ts";

const APPLICATION = "minecraft-tsmc-companion";
const NAMESPACE = "minecraft-tsmc";
const SERVICE = "minecraft-tsmc-livemap";
const HOSTNAME = "livemap.ts-mc.net";
const TAILNET_HOST = "minecraft-tsmc-livemap";
const LEGACY_ROUTES: ReadonlySet<string> = new Set([
  "networking.cfargotunnel.com/TunnelBinding/apps-minecraft-tsmc-bluemap-cf-tunnel",
  "networking.k8s.io/Ingress/apps-minecraft-tsmc-bluemap-ingress",
]);

const LIVEMAP: RetiredRouteRule = {
  application: APPLICATION,
  chart: APPLICATION,
  namespace: NAMESPACE,
  environmentId: "minecraft/tsmc",
  label: "Minecraft LiveMap",
  matches: ({ group, kind, name }) =>
    LEGACY_ROUTES.has(`${group}/${kind}/${name}`),
};

const Manifest = z
  .object({
    apiVersion: z.string(),
    kind: z.string(),
    metadata: z
      .object({ name: z.string(), namespace: z.string().optional() })
      .loose(),
    spec: z.record(z.string(), z.unknown()).optional(),
    subjects: z.array(z.unknown()).optional(),
  })
  .loose();
const FrozenApplication = z.object({
  operation: z.unknown().optional(),
  spec: z
    .object({
      source: z.unknown(),
      ignoreDifferences: z.array(z.unknown()).optional(),
    })
    .loose(),
  status: z
    .object({
      operationState: z.object({ phase: z.string() }).optional(),
    })
    .optional(),
});

function tunnelBindingMatches(manifest: z.infer<typeof Manifest>): boolean {
  const subjects = z
    .array(
      z.object({
        kind: z.string(),
        name: z.string(),
        spec: z.object({ fqdn: z.string() }).loose(),
      }),
    )
    .safeParse(manifest.subjects);
  if (!subjects.success || subjects.data.length !== 1) return false;
  const subject = subjects.data[0];
  if (subject === undefined) return false;
  return (
    manifest.apiVersion === "networking.cfargotunnel.com/v1alpha1" &&
    manifest.kind === "TunnelBinding" &&
    manifest.metadata.name === "apps-minecraft-tsmc-livemap-cf-tunnel" &&
    manifest.metadata.namespace === NAMESPACE &&
    subject.kind === "Service" &&
    subject.name === SERVICE &&
    subject.spec.fqdn === HOSTNAME
  );
}

function serviceMatches(manifest: z.infer<typeof Manifest>): boolean {
  const spec = z
    .object({
      selector: z.object({ app: z.string() }),
      ports: z.array(
        z.object({
          name: z.string(),
          protocol: z.string(),
          port: z.number(),
          targetPort: z.union([z.number(), z.string()]),
        }),
      ),
    })
    .safeParse(manifest.spec);
  if (!spec.success) return false;
  return (
    manifest.apiVersion === "v1" &&
    manifest.kind === "Service" &&
    manifest.metadata.name === SERVICE &&
    manifest.metadata.namespace === NAMESPACE &&
    spec.data.selector.app === "minecraft-tsmc" &&
    spec.data.ports.some(
      (port) =>
        port.name === "livemap" &&
        port.protocol === "TCP" &&
        port.port === 8100 &&
        port.targetPort === 8100,
    )
  );
}

function ingressMatches(manifest: z.infer<typeof Manifest>): boolean {
  const spec = z
    .object({
      defaultBackend: z.object({
        service: z.object({
          name: z.string(),
          port: z.object({ number: z.number() }),
        }),
      }),
      ingressClassName: z.string(),
      tls: z.array(z.object({ hosts: z.array(z.string()) })).optional(),
    })
    .safeParse(manifest.spec);
  if (!spec.success) return false;
  return (
    manifest.apiVersion === "networking.k8s.io/v1" &&
    manifest.kind === "Ingress" &&
    manifest.metadata.name === "apps-minecraft-tsmc-livemap-ingress" &&
    manifest.metadata.namespace === NAMESPACE &&
    spec.data.defaultBackend.service.name === SERVICE &&
    spec.data.defaultBackend.service.port.number === 8100 &&
    spec.data.ingressClassName === "tailscale" &&
    spec.data.tls?.some((entry) => entry.hosts.includes(TAILNET_HOST)) === true
  );
}

function routeMatches(manifest: z.infer<typeof Manifest>): boolean {
  switch (manifest.kind) {
    case "TunnelBinding":
      return tunnelBindingMatches(manifest);
    case "Service":
      return serviceMatches(manifest);
    case "Ingress":
      return ingressMatches(manifest);
    default:
      return false;
  }
}

async function requireFrozenCompanionSource(
  release: RetiredRouteRelease,
  app: string,
  read: (path: string) => Promise<unknown>,
) {
  const raw = await read(`${app}?refresh=hard`);
  const frozen = FrozenApplication.parse(raw);
  if (
    frozen.operation != null ||
    ["Running", "Terminating"].includes(
      frozen.status?.operationState?.phase ?? "",
    )
  )
    throw new Error(
      "Minecraft LiveMap pruning requires a settled, owned Application operation",
    );
  if (canonicalJson(release.source(raw)) !== canonicalJson(frozen.spec.source))
    throw new Error(
      "Minecraft LiveMap pruning requires the exact frozen companion source",
    );
  if ((frozen.spec.ignoreDifferences ?? []).length > 0)
    throw new Error(
      "Minecraft LiveMap pruning requires the repaired companion without ignored route fields",
    );
}

async function requireCanonicalRender(
  release: RetiredRouteRelease,
  app: string,
  read: (path: string) => Promise<unknown>,
) {
  const desired = z
    .object({ manifests: z.array(z.string()) })
    .parse(
      await read(
        `${app}/manifests?revision=${encodeURIComponent(release.revision)}`,
      ),
    )
    .manifests.map((manifest) => Manifest.parse(JSON.parse(manifest)));
  const desiredBinding = desired.find(
    (manifest) =>
      manifest.kind === "TunnelBinding" &&
      manifest.metadata.name === "apps-minecraft-tsmc-livemap-cf-tunnel",
  );
  const desiredIngress = desired.find(
    (manifest) =>
      manifest.kind === "Ingress" &&
      manifest.metadata.name === "apps-minecraft-tsmc-livemap-ingress",
  );
  const desiredService = desired.find(
    (manifest) =>
      manifest.kind === "Service" && manifest.metadata.name === SERVICE,
  );
  if (
    desiredBinding === undefined ||
    desiredIngress === undefined ||
    desiredService === undefined ||
    !routeMatches(desiredBinding) ||
    !routeMatches(desiredIngress) ||
    !routeMatches(desiredService)
  )
    throw new Error(
      "Minecraft LiveMap pruning requires the canonical hostname and Service in the frozen render",
    );
}

async function canonicalLiveObjectsApplied(
  app: string,
  read: (path: string) => Promise<unknown>,
): Promise<boolean> {
  for (const [group, version, kind, name] of [
    [
      "networking.cfargotunnel.com",
      "v1alpha1",
      "TunnelBinding",
      "apps-minecraft-tsmc-livemap-cf-tunnel",
    ],
    [
      "networking.k8s.io",
      "v1",
      "Ingress",
      "apps-minecraft-tsmc-livemap-ingress",
    ],
    ["", "v1", "Service", SERVICE],
  ] as const) {
    const query = new URLSearchParams({
      namespace: NAMESPACE,
      resourceName: name,
      group,
      version,
      kind,
    });
    let raw: unknown;
    try {
      raw = await read(`${app}/resource?${query.toString()}`);
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === "Argo API returned HTTP 404"
      )
        return false;
      throw error;
    }
    const result = z.object({ manifest: z.string() }).parse(raw);
    const live = Manifest.parse(JSON.parse(result.manifest));
    const trackingId = `${APPLICATION}:${group}/${kind}:${NAMESPACE}/${name}`;
    const annotations = z
      .record(z.string(), z.string())
      .parse(live.metadata["annotations"] ?? {});
    if (
      live.apiVersion !== (group === "" ? version : `${group}/${version}`) ||
      live.kind !== kind ||
      live.metadata.name !== name ||
      live.metadata.namespace !== NAMESPACE ||
      typeof live.metadata["uid"] !== "string" ||
      live.metadata["uid"].length === 0 ||
      live.metadata["deletionTimestamp"] !== undefined ||
      annotations["argocd.argoproj.io/hook"] !== undefined ||
      annotations["argocd.argoproj.io/tracking-id"] !== trackingId ||
      !routeMatches(live)
    )
      return false;
  }
  return true;
}

async function canonicalRouteIsApplied(
  release: RetiredRouteRelease,
  read: (path: string) => Promise<unknown>,
): Promise<boolean> {
  const app = encodeURIComponent(APPLICATION);
  await requireFrozenCompanionSource(release, app, read);
  await requireCanonicalRender(release, app, read);
  return await canonicalLiveObjectsApplied(app, read);
}

/**
 * The canonical route first lands in an ordinary guarded sync. Only a later
 * owned sync can prune the two exact legacy objects, after their replacement
 * is already live and the frozen render still declares it.
 */
export async function livemapSyncPrunes(
  release: RetiredRouteRelease,
  read: (path: string) => Promise<unknown>,
): Promise<boolean> {
  if (release.application !== APPLICATION) return false;
  if (
    release.chart !== LIVEMAP.chart ||
    release.namespace !== LIVEMAP.namespace ||
    release.environmentId !== LIVEMAP.environmentId
  )
    throw new Error(
      "Minecraft LiveMap pruning requires its exact registered scope",
    );
  if (!(await canonicalRouteIsApplied(release, read))) return false;
  return await retiredRouteSyncPrunes(LIVEMAP, release, read);
}

export function hasLiveLegacyLivemapRoutes(managed: unknown): boolean {
  return ManagedResourcesSchema.parse(managed).items.some((resource) => {
    const identity = `${resource.group ?? ""}/${resource.kind}/${resource.name}`;
    return (
      LEGACY_ROUTES.has(identity) &&
      parseObject(resource.liveState, resource, "liveState") !== null
    );
  });
}
