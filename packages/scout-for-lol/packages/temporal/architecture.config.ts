import { defineArchitecture } from "@shepherdjerred/architecture";

/**
 * The Temporal package is the contract between Workflows, Activities and their
 * clients, plus the deterministic Workflow code itself.
 *
 * From the bottom up:
 *
 * - contract modules: `contracts`, `notification-suppression-result`,
 *   `pipeline-contracts` and the contracts built on them
 * - what names the work: `activities` (types only), `identifiers`, `signals`
 * - `workflows/`, which run in the sandbox with `workflow-ui-interceptor`
 * - `index`, the barrel for clients
 *
 * Workflows, the backend's Activity implementations and clients all import the
 * contract modules, so those never reach up. Only `workflows/`, `signals` and
 * the interceptor use the Workflow API, so nothing a client loads may import
 * them.
 *
 * Not expressible here: "Workflows must not import the backend". The cruise is
 * scoped to this package's own tree (`includeOnly`), so a cross-package edge is
 * invisible to it. `oxlint.config.ts` in the Scout root forbids that import.
 */

/**
 * Every module and directory directly under `src/`, except `index.ts` (the
 * package barrel, which may re-export anything) and test files.
 * `architecture-boundaries.test.ts` asserts this list equals what is on disk.
 */
export const layers = [
  "activities",
  "activity-contracts",
  "contracts",
  "execution-metadata",
  "explore-history",
  "identifiers",
  "match-receipts",
  "notification-suppression-result",
  "pipeline-contracts",
  "personal-store-contracts",
  "rank-refresh-contracts",
  "signals",
  "silent-postmatch-backfill",
  "workflow-contracts",
  "workflow-ui-interceptor",
  "workflows",
];

/** The schemas and types that cross the boundary between Workflows, Activities and clients. */
const contractModules = [
  "contracts",
  "pipeline-contracts",
  "notification-suppression-result",
  "activity-contracts",
  "workflow-contracts",
  "personal-store-contracts",
  "rank-refresh-contracts",
  "explore-history",
  "match-receipts",
  "silent-postmatch-backfill",
];

/**
 * Everything a layer may not depend on, written as what it *may*. The package
 * barrel is a target too: it is not a layer, but importing it reaches every
 * layer at once.
 */
function everythingExcept(...allowed: string[]): string[] {
  return [...layers, "index"].filter((layer) => !allowed.includes(layer));
}

export default defineArchitecture({
  boundaries: [
    {
      name: "workflows-do-not-load-activities",
      comment:
        "Workflow code is replayed in a deterministic sandbox. It names the types of the " +
        "Activities it proxies and must not load an Activity, whose network, disk and clock " +
        "would run inside the replay. Use `import type`.",
      from: "workflows",
      to: ["activities"],
      typeImports: "exempt",
    },
    {
      name: "workflows-import-modules-by-name",
      comment:
        "The barrel exists for clients. A Workflow that imports it puts every contract in its " +
        "bundle, needed or not, so import the module itself.",
      from: "workflows",
      to: ["index"],
    },
    {
      name: "personal-store-contracts-is-contracts-only",
      comment:
        "The personal store's Workflow, Activity and Schedules share these schemas, so they may depend on the contracts only.",
      from: "personal-store-contracts",
      to: everythingExcept("personal-store-contracts", "contracts"),
    },
    {
      name: "rank-refresh-contracts-is-contracts-only",
      comment:
        "The rank-refresh Workflow, Activity and Schedule share these schemas, so they may depend on the contracts only.",
      from: "rank-refresh-contracts",
      to: everythingExcept("rank-refresh-contracts", "contracts"),
    },
    {
      name: "explore-history-is-contracts-only",
      comment:
        "The Explore history import's schemas and Workflow ID are shared by clients, the Activity " +
        "and the Workflow sandbox, so they may depend on the contracts only.",
      from: "explore-history",
      to: everythingExcept("explore-history", "contracts"),
    },
    {
      name: "contracts-is-a-leaf",
      comment:
        "`contracts.ts` holds the schemas and names every Workflow, Activity and client shares. " +
        "It is imported from the Workflow sandbox, from the backend and from clients, so anything " +
        "it imports becomes a dependency of all of them. It imports nothing from this package.",
      from: "contracts",
      to: everythingExcept("contracts"),
    },
    {
      name: "activity-contracts-is-contracts-only",
      comment:
        "The pipeline Activity contracts are pure schemas. They may build on the shared contracts but " +
        "must not reach into Workflow code, signals or the interceptor, which would drag the " +
        "Workflow sandbox into every Activity implementation.",
      from: "activity-contracts",
      to: everythingExcept(
        "activity-contracts",
        "contracts",
        "pipeline-contracts",
        "notification-suppression-result",
      ),
    },
    {
      name: "workflow-contracts-is-contracts-only",
      comment:
        "The pipeline Workflow contracts are pure schemas shared with clients that start and signal " +
        "Workflows. They may build on the shared contracts but must not import Workflow code, " +
        "signals or the interceptor.",
      from: "workflow-contracts",
      to: everythingExcept(
        "workflow-contracts",
        "contracts",
        "pipeline-contracts",
      ),
    },
    {
      name: "match-receipts-is-contracts-only",
      comment:
        "Match receipts are persisted and replayed, so their schema may depend on the contracts " +
        "only. Reaching into Workflow code would tie stored data to Workflow module layout.",
      from: "match-receipts",
      to: everythingExcept("match-receipts", "contracts", "pipeline-contracts"),
    },
    {
      name: "silent-postmatch-backfill-is-contracts-only",
      comment:
        "The backfill request schema is shared by the Workflow and its clients, so it may depend " +
        "on the contracts only.",
      from: "silent-postmatch-backfill",
      to: everythingExcept(
        "silent-postmatch-backfill",
        "contracts",
        "pipeline-contracts",
      ),
    },
    {
      name: "notification-suppression-result-is-a-leaf",
      comment:
        "One result schema that Activity contracts embed. It builds on the domain package only.",
      from: "notification-suppression-result",
      to: everythingExcept("notification-suppression-result"),
    },
    {
      name: "pipeline-contracts-is-contracts-only",
      comment:
        "The shared vocabulary of the match pipeline. Every other pipeline contract builds on " +
        "it, so it may depend on `contracts` only. The other modules named here are for tests.",
      from: "pipeline-contracts",
      to: everythingExcept(
        "pipeline-contracts",
        "contracts",
        "activity-contracts",
        "identifiers",
        "workflow-contracts",
      ),
    },
    {
      name: "pipeline-contracts-tests-only",
      comment:
        "The test checks the contracts and identifiers built on this module. The module itself " +
        "must not know them.",
      from: "pipeline-contracts",
      to: ["activity-contracts", "identifiers", "workflow-contracts"],
      tests: "exempt",
    },
    {
      name: "activities-only-describe-contracts",
      comment:
        "`activities.ts` is the type of the Activities the backend implements. A signature uses " +
        "contract types and nothing else.",
      from: "activities",
      to: everythingExcept("activities", ...contractModules),
    },
    {
      name: "identifiers-are-shared-with-clients",
      comment:
        "Workflow names, IDs and task queues. Clients load them outside the sandbox, so they " +
        "must not reach Workflow code, signals or the interceptor.",
      from: "identifiers",
      to: everythingExcept(
        "identifiers",
        "activities",
        "contracts",
        "pipeline-contracts",
      ),
    },
    {
      name: "identifiers-do-not-load-activities",
      comment:
        "The queue map is keyed by Activity name, which is a type. Workflows load this module, " +
        "so loading an Activity here would put it in their bundle.",
      from: "identifiers",
      to: ["activities"],
      typeImports: "exempt",
    },
    {
      name: "signals-only-carry-contracts",
      comment:
        "A signal has a name and a payload that clients and Workflows agree on. It must not " +
        "depend on the Workflow that handles it.",
      from: "signals",
      to: everythingExcept(
        "signals",
        "contracts",
        "pipeline-contracts",
        "workflow-contracts",
      ),
    },
    {
      name: "execution-metadata-is-a-leaf",
      comment:
        "The metadata schema is the same for every execution, so it knows no Scout contract or " +
        "Workflow.",
      from: "execution-metadata",
      to: everythingExcept("execution-metadata"),
    },
    {
      name: "workflow-ui-interceptor-knows-no-workflow",
      comment:
        "The interceptor runs around every Workflow and labels its steps with the metadata " +
        "schema. It must not depend on one Workflow or its contracts.",
      from: "workflow-ui-interceptor",
      to: everythingExcept("workflow-ui-interceptor", "execution-metadata"),
    },
    {
      name: "index-is-loadable-by-clients",
      comment:
        "Clients import the barrel outside the sandbox. `workflows/`, `signals` and the " +
        "interceptor use the Workflow API, and have their own package exports.",
      from: "index",
      to: everythingExcept("index", "identifiers", ...contractModules),
    },
  ],
});
