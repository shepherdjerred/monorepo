import type {
  ExposureLevel,
  PointStatus,
  SecurityLane,
} from "#shared/contract.ts";

export type SeedSubmodule = {
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly exposure: ExposureLevel;
  readonly pathGlobs: readonly string[];
  readonly sortOrder: number;
  readonly basePath: string;
  readonly pointSpecs: readonly {
    readonly lane: SecurityLane;
    readonly title: string;
    readonly file: string;
    readonly symbol: string;
    readonly lineStart: number;
    readonly status: PointStatus;
    readonly description: string;
  }[];
};

const LANE_TEMPLATES: readonly {
  readonly lane: SecurityLane;
  readonly suffix: string;
  readonly file: string;
  readonly symbol: string;
  readonly lineStart: number;
  readonly description: string;
}[] = [
  {
    lane: "entry_point",
    suffix: "HTTP API ingress handler",
    file: "src/server/routes.ts",
    symbol: "registerRoutes",
    lineStart: 24,
    description: "Primary HTTP request entry point accepting caller payloads.",
  },
  {
    lane: "entry_point",
    suffix: "Webhook & callback receiver",
    file: "src/server/webhooks.ts",
    symbol: "handleWebhook",
    lineStart: 41,
    description: "Inbound webhook route parsing signed external JSON events.",
  },
  {
    lane: "entry_point",
    suffix: "tRPC procedure dispatcher",
    file: "src/server/router.ts",
    symbol: "appRouter",
    lineStart: 18,
    description: "Typed RPC endpoint dispatching mutations and queries.",
  },
  {
    lane: "trust_boundary",
    suffix: "Tailscale identity header parser",
    file: "src/server/viewer.ts",
    symbol: "viewerFromRequest",
    lineStart: 15,
    description:
      "Translates ingress identity headers into typed actor context.",
  },
  {
    lane: "trust_boundary",
    suffix: "Request payload Zod boundary",
    file: "src/shared/contract.ts",
    symbol: "parseInput",
    lineStart: 88,
    description: "Strict schema validation before domain logic executes.",
  },
  {
    lane: "access_control",
    suffix: "Bearer token verifier",
    file: "src/server/auth.ts",
    symbol: "verifyBearerToken",
    lineStart: 32,
    description: "Constant-time comparison for machine service tokens.",
  },
  {
    lane: "access_control",
    suffix: "Resource ownership check",
    file: "src/server/permissions.ts",
    symbol: "assertCanMutate",
    lineStart: 54,
    description: "Verifies caller scope before modifying persisted state.",
  },
  {
    lane: "sink",
    suffix: "PostgreSQL parameterized query",
    file: "src/infrastructure/repository.ts",
    symbol: "commitWrite",
    lineStart: 112,
    description: "Database mutation sink through Prisma query builder.",
  },
  {
    lane: "sink",
    suffix: "Outbound subprocess / HTTP call",
    file: "src/infrastructure/client.ts",
    symbol: "dispatchExternal",
    lineStart: 67,
    description: "Egress call to upstream API or host command runner.",
  },
  {
    lane: "sink",
    suffix: "HTML / Markdown render sink",
    file: "src/client/render.tsx",
    symbol: "renderContent",
    lineStart: 29,
    description: "Renders untrusted or semi-trusted user text into DOM.",
  },
  {
    lane: "security_config",
    suffix: "CORS & security headers policy",
    file: "src/server/headers.ts",
    symbol: "securityHeaders",
    lineStart: 12,
    description: "Configures CSP, frame ancestors, and CORS origin rules.",
  },
  {
    lane: "security_config",
    suffix: "Secret & env bootstrap loader",
    file: "src/server/config.ts",
    symbol: "loadBootstrapConfig",
    lineStart: 9,
    description: "Loads credentials from environment without logging secrets.",
  },
];

type SubmoduleMeta = {
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly exposure: ExposureLevel;
  readonly pathGlobs: readonly string[];
  readonly basePath: string;
  readonly statusPattern: readonly PointStatus[];
};

const MONOREPO_SUBMODULE_META: readonly SubmoduleMeta[] = [
  {
    slug: "scout-api",
    name: "Scout API",
    description: "Public-facing League of Legends bot & web API backend.",
    exposure: "public",
    pathGlobs: ["packages/scout-for-lol/packages/backend/**"],
    basePath: "packages/scout-for-lol/packages/backend",
    statusPattern: [
      "verified",
      "stale",
      "verified",
      "verified",
      "verified",
      "verified",
      "unverified",
      "verified",
      "stale",
      "verified",
      "verified",
      "verified",
    ],
  },
  {
    slug: "alert-dashboard",
    name: "Hub (Alert Dashboard)",
    description:
      "Tailnet operations hub hosting console modules and SSE streams.",
    exposure: "tailnet",
    pathGlobs: ["packages/alert-dashboard/**"],
    basePath: "packages/alert-dashboard",
    statusPattern: [
      "verified",
      "verified",
      "verified",
      "verified",
      "verified",
      "verified",
      "verified",
      "verified",
      "stale",
      "verified",
      "verified",
      "verified",
    ],
  },
  {
    slug: "toolkit",
    name: "Toolkit CLI",
    description:
      "Local developer and agent CLI wrapping homelab APIs and 1Password.",
    exposure: "local",
    pathGlobs: ["packages/toolkit/**"],
    basePath: "packages/toolkit",
    statusPattern: [
      "verified",
      "unverified",
      "verified",
      "verified",
      "verified",
      "verified",
      "unverified",
      "verified",
      "stale",
      "unverified",
      "verified",
      "verified",
    ],
  },
  {
    slug: "tasknotes-server",
    name: "TaskNotes Sync Server",
    description:
      "PostgreSQL-backed sync server for macOS, iOS, and Windows clients.",
    exposure: "tailnet",
    pathGlobs: ["packages/tasknotes-server/**"],
    basePath: "packages/tasknotes-server",
    statusPattern: [
      "verified",
      "verified",
      "verified",
      "verified",
      "stale",
      "verified",
      "verified",
      "verified",
      "unverified",
      "verified",
      "verified",
      "verified",
    ],
  },
  {
    slug: "temporal-activities",
    name: "Temporal Activities",
    description: "Cluster-internal workflow workers and scheduled operations.",
    exposure: "internal",
    pathGlobs: ["packages/temporal/**"],
    basePath: "packages/temporal",
    statusPattern: [
      "verified",
      "unverified",
      "verified",
      "verified",
      "verified",
      "unverified",
      "verified",
      "verified",
      "stale",
      "verified",
      "unverified",
      "verified",
    ],
  },
  {
    slug: "homelab-ingress",
    name: "Homelab Ingress & Gateway",
    description:
      "Cloudflare tunnel, Tailscale ingress, and Kubernetes network policies.",
    exposure: "public",
    pathGlobs: ["packages/homelab/src/cdk8s/**"],
    basePath: "packages/homelab/src/cdk8s",
    statusPattern: [
      "verified",
      "verified",
      "stale",
      "verified",
      "verified",
      "verified",
      "verified",
      "unverified",
      "verified",
      "unverified",
      "verified",
      "verified",
    ],
  },
  {
    slug: "delivery",
    name: "Delivery Controller",
    description: "Release dispatcher and GitOps deployment coordinator.",
    exposure: "tailnet",
    pathGlobs: ["packages/delivery/**"],
    basePath: "packages/delivery",
    statusPattern: [
      "verified",
      "verified",
      "verified",
      "stale",
      "verified",
      "verified",
      "verified",
      "verified",
      "verified",
      "unverified",
      "verified",
      "stale",
    ],
  },
  {
    slug: "tracker",
    name: "Tracker & Forum",
    description: "Issue tracker and cross-agent forum service.",
    exposure: "tailnet",
    pathGlobs: ["packages/tracker/**"],
    basePath: "packages/tracker",
    statusPattern: [
      "verified",
      "unverified",
      "verified",
      "verified",
      "verified",
      "verified",
      "stale",
      "verified",
      "verified",
      "verified",
      "unverified",
      "verified",
    ],
  },
  {
    slug: "flags",
    name: "Feature Flags Service",
    description: "Typed runtime configuration and targeting evaluation API.",
    exposure: "internal",
    pathGlobs: ["packages/flags/**"],
    basePath: "packages/flags",
    statusPattern: [
      "verified",
      "verified",
      "verified",
      "verified",
      "verified",
      "verified",
      "verified",
      "verified",
      "unverified",
      "unverified",
      "verified",
      "verified",
    ],
  },
  {
    slug: "incidents",
    name: "Hub Incidents Module",
    description:
      "Incident coordination, Alertmanager receiver, and command leases.",
    exposure: "tailnet",
    pathGlobs: ["packages/incidents/**"],
    basePath: "packages/incidents",
    statusPattern: [
      "verified",
      "verified",
      "verified",
      "verified",
      "verified",
      "verified",
      "verified",
      "verified",
      "verified",
      "verified",
      "stale",
      "verified",
    ],
  },
];

export const MONOREPO_SUBMODULES: readonly SeedSubmodule[] =
  MONOREPO_SUBMODULE_META.map((meta, index) => ({
    slug: meta.slug,
    name: meta.name,
    description: meta.description,
    exposure: meta.exposure,
    pathGlobs: meta.pathGlobs,
    sortOrder: index,
    basePath: meta.basePath,
    pointSpecs: LANE_TEMPLATES.map((template, idx) => ({
      lane: template.lane,
      title: `${meta.name}: ${template.suffix}`,
      file: `${meta.basePath}/${template.file}`,
      symbol: template.symbol,
      lineStart: template.lineStart,
      status: meta.statusPattern[idx] ?? "unverified",
      description: template.description,
    })),
  }));
