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
 * One invariant is only partly expressed. Workflow code must not load an
 * Activity implementation into the replay sandbox, but it must import the types
 * it gives to `proxyActivities`. dependency-cruiser cannot label type-only
 * edges in this repository (see `@shepherdjerred/architecture`'s README), so a
 * rule against all of `activities/` would forbid the documented Temporal idiom.
 * The workflow boundary names the Activity helpers no workflow proxies instead.
 */
export default defineArchitecture({ boundaries, owners });
