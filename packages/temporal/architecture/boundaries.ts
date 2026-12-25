import type { ArchitectureDefinition } from "@shepherdjerred/architecture/definition";
import { everythingExcept } from "./layers.ts";

/**
 * Helpers that run commands, clone repositories or read the Activity context.
 * No workflow proxies one, so a workflow and its tests may not even name their
 * types.
 */
const activityHelpers = [
  "activity-heartbeat",
  "activity-observability",
  "bot-clone",
  "command-failure",
  "command-runner",
  "index",
  "temporal-context",
].map((name) => `activities/${name}`);

/**
 * What each layer may import. A boundary also holds the layer's tests, so some
 * allow a layer that only a test imports. The owner of that layer, in
 * `owners.ts`, then keeps product code out.
 */
export const boundaries = [
  {
    name: "workflows-stay-in-the-sandbox",
    comment:
      "Workflow code is replayed in a deterministic sandbox without credentials. Clients, " +
      "configuration, metrics and the helpers Activities use for I/O do not work there. Call an " +
      "Activity through `proxyActivities` instead. `lib/` and `schedules/` are for tests only.",
    from: "workflows",
    to: [
      ...everythingExcept(
        "workflows",
        "activities",
        "lib",
        "schedules",
        "shared",
      ),
      ...activityHelpers,
    ],
  },
  {
    name: "workflows-do-not-load-activities",
    comment:
      "The worker bundles everything a workflow loads and replays it in the sandbox, so an " +
      "Activity-side module would run its network, disk and clock there. Use `import type` for " +
      "`proxyActivities`, and put a schema, contract or formatter both sides load in `shared/`.",
    from: "workflows",
    to: ["activities"],
    tests: "exempt",
    typeImports: "exempt",
  },
  {
    name: "activities-do-not-depend-on-workflows",
    comment:
      "Activities are ordinary async functions the worker can run on their own. Depending on " +
      "a workflow inverts the relationship and drags the workflow bundle into the activity " +
      "worker. The worker and the event bridge start Activities, not the other way round. " +
      "`worker-config` is for tests only.",
    from: "activities",
    to: everythingExcept(
      "activities",
      "client",
      "config",
      "lib",
      "observability",
      "schedules",
      "shared",
      "worker-config",
    ),
  },
  {
    name: "schedules-only-declare-and-reconcile",
    comment:
      "A schedule names its workflow by string and passes a literal input. It must not depend on " +
      "configuration, a worker or event ingress: the reconciler applies the same definitions from " +
      "every worker that starts. `workflows/` is for tests only.",
    from: "schedules",
    to: everythingExcept(
      "schedules",
      "activities",
      "lib",
      "observability",
      "shared",
      "workflows",
    ),
  },
  {
    name: "event-bridge-only-starts-workflows",
    comment:
      "Event ingress checks an outside event and starts or signals a workflow by name through the " +
      "client it is given. Importing a workflow or an Activity would run that work in the bridge, " +
      "without retries or history.",
    from: "event-bridge",
    to: everythingExcept(
      "event-bridge",
      "config",
      "lib",
      "observability",
      "shared",
    ),
  },
  {
    name: "shared-does-not-depend-on-the-temporal-runtime",
    comment:
      "`shared/` is the foundation layer: schemas, pure helpers, and task-queue names. It has " +
      "to stay usable from a workflow, an activity, and a plain script alike, which means it " +
      "cannot reach up into any of them.",
    from: "shared",
    to: everythingExcept("shared", "lib"),
  },
  {
    name: "lib-does-not-depend-on-the-temporal-runtime",
    comment:
      "`lib/` holds clients for outside systems — Alertmanager, GitHub, the Temporal " +
      "connection itself. They are called by the runtime layer, never the other way round, and " +
      "take their settings from the caller instead of `config/`. `worker-factory` is for tests only.",
    from: "lib",
    to: everythingExcept(
      "lib",
      "client",
      "observability",
      "shared",
      "worker-factory",
    ),
  },
  {
    name: "observability-does-not-start-work",
    comment:
      "Metrics, logs and traces describe what other layers did. They must not read product " +
      "configuration, open a Temporal client or reach the layers that start work.",
    from: "observability",
    to: everythingExcept("observability", "activities", "lib", "shared"),
  },
  {
    name: "config-does-not-depend-on-its-readers",
    comment:
      "`config/` parses the environment and flags with the schemas in `shared/`, and the layers " +
      "above read the result. Importing one of them here would let a setting depend on its user.",
    from: "config",
    to: everythingExcept("config", "observability", "shared"),
  },
  {
    name: "client-only-connects",
    comment:
      "The Temporal client opens connections and stamps execution metadata. It must not know " +
      "which Activity uses it or which workflow it starts.",
    from: "client",
    to: everythingExcept("client", "lib", "shared"),
  },
  {
    name: "worker-config-only-assigns-activities",
    comment:
      "`worker-config` maps each worker role to its queues and Activities. Tests and the factory " +
      "read that map without starting a worker, so it must not reach one.",
    from: "worker-config",
    to: everythingExcept("worker-config", "activities", "shared"),
  },
  {
    name: "worker-factory-takes-activities-from-worker-config",
    comment:
      "The factory builds a worker from the role map. An Activity imported directly would be " +
      "registered without its role, and so with the wrong queue and credentials.",
    from: "worker-factory",
    to: everythingExcept(
      "worker-factory",
      "lib",
      "observability",
      "shared",
      "worker-config",
    ),
  },
] satisfies ArchitectureDefinition["boundaries"];
