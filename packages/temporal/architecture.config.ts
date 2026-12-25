import { defineArchitecture } from "@shepherdjerred/architecture";
import { boundaries } from "./architecture/boundaries.ts";
import { owners } from "./architecture/owners.ts";

/**
 * From the bottom up:
 *
 * - foundation (`shared/`, `lib/`, `observability/`, `config/`, `client.ts`)
 * - Temporal runtime (`activities/`, `workflows/`, `schedules/`, `event-bridge/`)
 * - the process (`worker-config.ts`, `worker-factory.ts`, `worker.ts`)
 *
 * `boundaries` says what each layer may import, and `owners` says who may
 * import it. Tests are exempt from most owners, so a workflow test may use a
 * client that a workflow may not.
 *
 * Workflow code must not load an Activity implementation into the replay
 * sandbox, but it must import the types it gives to `proxyActivities`.
 * `workflows-do-not-load-activities` allows `import type` and refuses the rest.
 * What both sides load, such as a report formatter or a contract, sits in
 * `shared/`.
 */
export default defineArchitecture({ boundaries, owners });
