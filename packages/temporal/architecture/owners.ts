import type { ArchitectureDefinition } from "@shepherdjerred/architecture/definition";

/**
 * Who may import each layer. A file added anywhere else is refused without
 * being listed. An importer named by file is the only one of its directory, and
 * the rest of that directory stays refused.
 */
export const owners = [
  {
    name: "worker-is-the-entry-point",
    comment:
      "Importing `worker.ts` starts a worker, so it is run and never imported.",
    module: "worker",
  },
  {
    name: "workflow-worker-aot-is-an-entry-point",
    comment:
      "Importing `workflow-worker-aot.ts` starts the AOT workflow worker, so it is run and never imported.",
    module: "workflow-worker-aot",
  },
  {
    name: "worker-factory-belongs-to-the-worker",
    comment: "Only the entry point creates workers.",
    module: "worker-factory",
    allowedFrom: ["worker"],
    tests: "exempt",
  },
  {
    name: "worker-config-belongs-to-the-worker",
    comment:
      "It imports every Activity, so any other importer would load all of them.",
    module: "worker-config",
    allowedFrom: ["worker", "worker-factory"],
    tests: "exempt",
  },
  {
    name: "event-bridge-belongs-to-the-worker",
    comment:
      "The bridge holds webhooks and gateway connections for the process. Only the entry point " +
      "decides whether this role runs it.",
    module: "event-bridge",
    allowedFrom: ["worker"],
  },
  {
    name: "schedules-are-read-by-the-worker-and-activities",
    comment:
      "The worker reconciles the declared schedules when it starts, and an Activity may compare " +
      "them with what is live. A workflow that read them would replay with a different list.",
    module: "schedules",
    allowedFrom: ["activities", "worker"],
    tests: "exempt",
  },
  {
    name: "workflows-are-loaded-by-path",
    comment:
      "The worker bundles workflows from a path and callers start them by name. An import would " +
      "load workflow code outside the sandbox.",
    module: "workflows",
    tests: "exempt",
  },
  {
    name: "activities-run-in-the-worker",
    comment:
      "The worker registers Activities and workflows name their types. Anything else that needs " +
      "one starts a workflow. One file predates the rule: startup restores the Discord archive " +
      "metrics.",
    module: "activities",
    allowedFrom: [
      "worker",
      "worker-config",
      "workflows",
      "observability/restore-startup-metrics",
    ],
    tests: "exempt",
  },
  {
    name: "config-is-read-where-work-runs",
    comment:
      "Activities, the event bridge and the worker read configuration and pass it down. A workflow " +
      "that read it would replay with a different value.",
    module: "config",
    allowedFrom: [
      "activities",
      "event-bridge",
      "worker",
      "workflow-worker-aot",
    ],
  },
  {
    name: "client-is-for-activities",
    comment:
      "Workflows use the workflow API, and the bridge and the schedule reconciler are given the " +
      "worker's client. `lib/imessage-chat` opens its own to answer a message.",
    module: "client",
    allowedFrom: ["activities", "lib/imessage-chat"],
    tests: "exempt",
  },
  {
    name: "observability-stays-out-of-workflows",
    comment:
      "Metrics and logs are side effects, and a replay would repeat them. Workflows, schedule " +
      "definitions and `shared/` must not record any.",
    module: "observability",
    allowedFrom: [
      "activities",
      "config",
      "event-bridge",
      "lib",
      "schedules/reconciliation",
      "worker",
      "worker-factory",
      "workflow-worker-aot",
    ],
  },
  {
    name: "lib-stays-out-of-workflows",
    comment:
      "`lib/` holds clients for outside systems, which a workflow may not call. `shared/alerts` " +
      "uses the Alertmanager payload type, two metrics modules describe its budgets and devices, " +
      "and the workflow test support leases a Temporal test server.",
    module: "lib",
    allowedFrom: [
      "activities",
      "client",
      "event-bridge",
      "observability/metrics-ai-budget",
      "observability/metrics-litter-robot",
      "schedules/reconciliation",
      "shared/alerts",
      "worker",
      "worker-factory",
      "workflow-worker-aot",
      "workflows/test-support",
    ],
    tests: "exempt",
  },
] satisfies ArchitectureDefinition["owners"];
