import { SERVICE_CATALOG } from "@shepherdjerred/ops-model/catalog.ts";
import { CATALOG_CORE } from "@shepherdjerred/ops-model/delivery-catalog/core.ts";
import { imageRepository } from "@shepherdjerred/ops-model/delivery-catalog/ops-view.ts";
import { APP_HOSTS, TOOL_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import {
  SMOKE_PORT_OFFSET,
  TAILNET_DOMAIN,
  type ResolvedServiceScaffoldSpec,
} from "./schema.ts";

export type PortRegistration = {
  readonly port: number;
  readonly owner: string;
};

export type ScaffoldCollisionContext = {
  readonly serviceIds: readonly string[];
  readonly groupIds: readonly string[];
  readonly packageNames: readonly string[];
  readonly imageNames: readonly string[];
  readonly pendingPrivateImages: readonly string[];
  readonly tailnetHosts: readonly string[];
  readonly usedPorts: readonly PortRegistration[];
  readonly hubModules: readonly string[];
};

export type ScaffoldCollision = {
  readonly field: "name" | "host" | "port";
  readonly severity: "error" | "warning";
  readonly code:
    | "service_exists"
    | "group_exists"
    | "package_exists"
    | "image_exists"
    | "module_exists"
    | "host_exists"
    | "port_conflict"
    | "smoke_port_conflict";
  readonly message: string;
};

/**
 * Known first-party service ports from `endpoint.ts` and workload charts.
 * Used as the zero-IO default in browser/CLI previews; CLI callers with disk
 * access may merge additional discovered ports via `ScaffoldCollisionContext`.
 */
export const KNOWN_SERVICE_PORTS: readonly PortRegistration[] = [
  { port: 7233, owner: "temporal" },
  { port: 7341, owner: "alert-dashboard" },
  { port: 7351, owner: "tracker" },
  { port: 7352, owner: "golink" },
  { port: 7353, owner: "delivery" },
  { port: 7360, owner: "flags" },
  { port: 7361, owner: "flags (eval)" },
  { port: 7370, owner: "errors / mail / charts" },
  { port: 7371, owner: "errors (ingest) / mail (api)" },
  { port: 7380, owner: "ci-cache" },
  { port: 7408, owner: "experiments" },
  { port: 7420, owner: "test-engine / storm-stats" },
  { port: 7421, owner: "storm-stats (admin)" },
  { port: 7422, owner: "storm-stats (ingest)" },
  { port: 7425, owner: "storm-account" },
  { port: 7430, owner: "feeds" },
  { port: 7431, owner: "feeds (reader)" },
  { port: 7440, owner: "artifacts" },
  { port: 7460, owner: "agents / analytics" },
  { port: 7461, owner: "analytics (ingest)" },
  { port: 9867, owner: "pinchtab" },
];

/** Default Hub module IDs mirrored from `packages/alert-dashboard/architecture.config.ts`. */
export const KNOWN_HUB_MODULES: readonly string[] = [
  "agents",
  "browser",
  "experiments",
  "incidents",
  "llm",
  "merge",
  "security",
  "tracker",
];

function extractTailnetLabel(url: string): string | undefined {
  try {
    const hostname = new URL(url).hostname;
    const suffix = `.${TAILNET_DOMAIN}`;
    return hostname.endsWith(suffix)
      ? hostname.slice(0, -suffix.length)
      : undefined;
  } catch {
    return undefined;
  }
}

function collectDefaultPackageNames(): string[] {
  const names = new Set<string>();
  for (const service of [
    ...CATALOG_CORE.services,
    ...SERVICE_CATALOG.services,
  ]) {
    if (service.package !== undefined) names.add(service.package);
  }
  return [...names].toSorted();
}

function collectDefaultImageNames(): string[] {
  const names = new Set<string>();
  for (const service of CATALOG_CORE.services) {
    for (const component of service.components) {
      if (component.name.startsWith("image:")) {
        names.add(imageRepository(component.name.slice("image:".length)));
      }
    }
  }
  for (const service of SERVICE_CATALOG.services) {
    for (const image of service.images) names.add(image);
  }
  return [...names].toSorted();
}

function collectDefaultTailnetHosts(): string[] {
  const hosts = new Set<string>();
  for (const url of [
    ...Object.values(APP_HOSTS),
    ...Object.values(TOOL_HOSTS),
  ]) {
    const label = extractTailnetLabel(url);
    if (label !== undefined) hosts.add(label);
  }
  return [...hosts].toSorted();
}

/**
 * Pure, zero-IO collision context derived from the bundled catalog documents,
 * tool links, and known first-party port registrations.
 */
export function defaultCollisionContext(): ScaffoldCollisionContext {
  const serviceIds = new Set<string>([
    ...CATALOG_CORE.services.map((service) => service.id),
    ...SERVICE_CATALOG.services.map((service) => service.id),
  ]);
  return {
    serviceIds: [...serviceIds].toSorted(),
    groupIds: CATALOG_CORE.groups.map((group) => group.id).toSorted(),
    packageNames: collectDefaultPackageNames(),
    imageNames: collectDefaultImageNames(),
    pendingPrivateImages: [],
    tailnetHosts: collectDefaultTailnetHosts(),
    usedPorts: KNOWN_SERVICE_PORTS,
    hubModules: KNOWN_HUB_MODULES,
  };
}

function checkHostedNameCollisions(
  spec: ResolvedServiceScaffoldSpec,
  context: ScaffoldCollisionContext,
): ScaffoldCollision[] {
  const collisions: ScaffoldCollision[] = [];
  if (context.serviceIds.includes(spec.name)) {
    collisions.push({
      field: "name",
      severity: "error",
      code: "service_exists",
      message: `Service "${spec.name}" is already declared in catalog-document.json / services.json.`,
    });
  }
  if (context.groupIds.includes(spec.name)) {
    collisions.push({
      field: "name",
      severity: "error",
      code: "group_exists",
      message: `Catalog group "${spec.name}" already exists in catalog-document.json.`,
    });
  }
  if (context.packageNames.includes(spec.name)) {
    collisions.push({
      field: "name",
      severity: "error",
      code: "package_exists",
      message: `Workspace package "packages/${spec.name}" already exists.`,
    });
  }
  const isPreProvisionedPrivate =
    spec.visibility === "private" &&
    context.pendingPrivateImages.includes(spec.name);
  if (!isPreProvisionedPrivate && context.imageNames.includes(spec.name)) {
    collisions.push({
      field: "name",
      severity: "error",
      code: "image_exists",
      message: `Image "${spec.name}" is already registered in image-registry.json or owned by an existing catalog service.`,
    });
  }
  return collisions;
}

function checkPortCollisions(
  candidatePort: number,
  usedPorts: readonly PortRegistration[],
): ScaffoldCollision[] {
  const collisions: ScaffoldCollision[] = [];
  const candidateSmoke = candidatePort + SMOKE_PORT_OFFSET;
  for (const registration of usedPorts) {
    const existingSmoke = registration.port + SMOKE_PORT_OFFSET;
    if (registration.port === candidatePort) {
      collisions.push({
        field: "port",
        severity: "warning",
        code: "port_conflict",
        message: `Port ${String(candidatePort)} is already used by ${registration.owner}. Pick a distinct port to avoid local dev and smoke collisions.`,
      });
    } else if (existingSmoke === candidatePort) {
      collisions.push({
        field: "port",
        severity: "error",
        code: "smoke_port_conflict",
        message: `Port ${String(candidatePort)} collides with the smoke port (${String(existingSmoke)}) of ${registration.owner}.`,
      });
    }
    if (registration.port === candidateSmoke) {
      collisions.push({
        field: "port",
        severity: "error",
        code: "smoke_port_conflict",
        message: `Smoke port ${String(candidateSmoke)} (port + 10000) collides with ${registration.owner}'s listening port ${String(registration.port)}.`,
      });
    }
  }
  return collisions;
}

/**
 * Checks a resolved scaffold spec against the service catalog, host registry,
 * Hub modules, and port registry (including both `port` and `port + 10_000`
 * smoke ports).
 */
export function detectScaffoldCollisions(
  spec: ResolvedServiceScaffoldSpec,
  context: ScaffoldCollisionContext = defaultCollisionContext(),
): readonly ScaffoldCollision[] {
  if (spec.kind === "module") {
    return context.hubModules.includes(spec.name)
      ? [
          {
            field: "name",
            severity: "error",
            code: "module_exists",
            message: `Hub module "${spec.name}" already exists in packages/alert-dashboard/src/modules/${spec.name}.`,
          },
        ]
      : [];
  }

  const collisions = checkHostedNameCollisions(spec, context);
  if (spec.host !== undefined && context.tailnetHosts.includes(spec.host)) {
    collisions.push({
      field: "host",
      severity: "error",
      code: "host_exists",
      message: `Tailnet hostname "${spec.host}.${TAILNET_DOMAIN}" is already claimed in platform-model.json.`,
    });
  }
  if (spec.port !== undefined) {
    collisions.push(...checkPortCollisions(spec.port, context.usedPorts));
  }
  return collisions;
}
