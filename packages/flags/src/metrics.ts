import { createConsoleRegistry } from "@shepherdjerred/console-server";
import { Counter, Gauge, type Registry } from "prom-client";
import { toFlagsRepository, type FlagsStoreInput } from "./repository.ts";

export type FlagsSurface = "management" | "evaluation";

/** Which API answered: the `/v1` REST routes or a tRPC procedure. */
export type FlagsApi = "rest" | "trpc";

export type FlagsRouteLabel =
  | "healthz"
  | "snapshot"
  | "evaluate"
  | "deployments"
  | "diff"
  | "deployment"
  | "flag"
  | "apply"
  | "create_missing"
  | "retire"
  | "history"
  | "metadata"
  | "archive"
  | "exceptions"
  | "usage"
  | "other";

/**
 * The flags service's own metrics on the console registry that `/metrics`
 * renders. `flags_http_requests_total` counts the `/v1` API (`api="rest"`) and
 * the snapshot and evaluate procedures (`api="trpc"`) on both listeners with
 * bounded route labels, so a REST route can be deleted once its count is zero;
 * every management-port request (tRPC, the client build, probes) is also in
 * the kit's `flags_http_request_duration_seconds`.
 */
export type FlagsMetrics = {
  readonly registry: Registry;
  readonly recordRequest: (
    surface: FlagsSurface,
    api: FlagsApi,
    route: FlagsRouteLabel,
    status: number,
  ) => void;
};

const SNAPSHOT_PATH = /^\/v1\/deployments\/[^/]+\/[^/]+\/snapshot$/u;
const DEPLOYMENT_PATH = /^\/v1\/deployments\/[^/]+\/[^/]+$/u;
const FLAG_PATH = /^\/v1\/deployments\/[^/]+\/[^/]+\/flags\/[^/]+$/u;
const APPLY_PATH = /^\/v1\/deployments\/[^/]+\/[^/]+\/apply$/u;
const CREATE_MISSING_PATH =
  /^\/v1\/deployments\/[^/]+\/[^/]+\/create-missing$/u;
const RETIRE_PATH = /^\/v1\/deployments\/[^/]+\/[^/]+\/retire$/u;
const HISTORY_PATH =
  /^\/v1\/deployments\/[^/]+\/[^/]+\/flags\/[^/]+\/history$/u;
const METADATA_PATH = /^\/v1\/deployments\/[^/]+\/[^/]+\/metadata$/u;

const EXACT_MANAGEMENT_ROUTES: Readonly<Record<string, FlagsRouteLabel>> = {
  "/v1/deployments": "deployments",
  "/v1/diff": "diff",
  "/v1/archive": "archive",
  "/v1/exceptions": "exceptions",
  "/v1/usage": "usage",
};

const PATTERN_MANAGEMENT_ROUTES: readonly (readonly [
  RegExp,
  FlagsRouteLabel,
])[] = [
  [DEPLOYMENT_PATH, "deployment"],
  [FLAG_PATH, "flag"],
  [APPLY_PATH, "apply"],
  [CREATE_MISSING_PATH, "create_missing"],
  [RETIRE_PATH, "retire"],
  [HISTORY_PATH, "history"],
  [METADATA_PATH, "metadata"],
];

function classifyManagementRoute(path: string): FlagsRouteLabel {
  const exact = EXACT_MANAGEMENT_ROUTES[path];
  if (exact !== undefined) return exact;
  for (const [pattern, label] of PATTERN_MANAGEMENT_ROUTES) {
    if (pattern.test(path)) return label;
  }
  return "other";
}

export function classifyFlagsRoute(
  surface: FlagsSurface,
  path: string,
): FlagsRouteLabel {
  if (path === "/healthz") return "healthz";
  if (path === "/v1/evaluate") return "evaluate";
  if (SNAPSHOT_PATH.test(path)) return "snapshot";
  return surface === "evaluation" ? "other" : classifyManagementRoute(path);
}

/**
 * The registry `/metrics` serves: the console defaults (`service="flags"`,
 * process metrics prefixed `flags_`), the request counter, and gauges
 * read from `store` on every scrape.
 */
export function createFlagsMetrics(
  storeInput: FlagsStoreInput,
  registry: Registry = createConsoleRegistry("flags"),
): FlagsMetrics {
  const store = toFlagsRepository(storeInput);
  const requests = new Counter({
    name: "flags_http_requests_total",
    help: "Requests to the flags /v1 API and evaluation tRPC procedures on either listener.",
    labelNames: ["surface", "api", "route", "status"] as const,
    registers: [registry],
  });
  new Gauge({
    name: "flags_deployments",
    help: "Stored feature-flag deployment documents.",
    registers: [registry],
    async collect() {
      const deployments = await store.list();
      this.set(deployments.length);
    },
  });
  new Gauge({
    name: "flags_defined_total",
    help: "Stored flag definitions across all deployments.",
    registers: [registry],
    async collect() {
      const deployments = await store.list();
      this.set(
        deployments.reduce((sum, deployment) => sum + deployment.flagCount, 0),
      );
    },
  });
  new Gauge({
    name: "flags_deployment_flags",
    help: "Stored flag definitions per deployment.",
    labelNames: ["deployment"] as const,
    registers: [registry],
    async collect() {
      const deployments = await store.list();
      this.reset();
      for (const deployment of deployments) {
        this.set({ deployment: deployment.id }, deployment.flagCount);
      }
    },
  });
  new Gauge({
    name: "flags_deployment_revision",
    help: "Stored document revision per deployment.",
    labelNames: ["deployment"] as const,
    registers: [registry],
    async collect() {
      const deployments = await store.list();
      this.reset();
      for (const deployment of deployments) {
        this.set({ deployment: deployment.id }, deployment.revision);
      }
    },
  });
  const resets = new Counter({
    name: "flags_database_idle_connection_resets_total",
    help: "Times the server closed idle PostgreSQL connections that had stopped answering.",
    registers: [registry],
  });
  const retries = new Counter({
    name: "flags_database_read_retries_total",
    help: "Snapshot and evaluation reads run a second time, by what came of it: answered, slow (the first run answered after all) or failed.",
    labelNames: ["outcome"] as const,
    registers: [registry],
  });
  // Present at zero, so that the first increase is visible.
  for (const outcome of ["answered", "slow", "failed"] as const) {
    retries.inc({ outcome }, 0);
  }
  store.recovery.observe((event) => {
    if (event.kind === "reset") resets.inc();
    else retries.inc({ outcome: event.outcome });
  });
  return {
    registry,
    recordRequest(surface, api, route, status) {
      requests.inc({ surface, api, route, status: String(status) });
    },
  };
}
