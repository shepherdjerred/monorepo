import { defineArchitecture } from "@shepherdjerred/architecture";
import { evidence } from "./architecture/evidence.ts";
import { features } from "./architecture/features.ts";
import { foundations } from "./architecture/foundations.ts";
import { owners } from "./architecture/owners.ts";

/**
 * The backend is domain-sliced, not cleanly stratified, and these rules
 * describe the part of it that genuinely is one-way.
 *
 * What is enforced is the outside of the graph. The cross-cutting layers
 * (`configuration/`, `observability/`, `utils/`, `metrics/`) sit underneath
 * everything and must not reach back up. The persistence layers (`database/`,
 * `storage/`, `report-store/`) are driven by the application and must not
 * reach into it or into a transport. `analytics/` is a read-only query layer
 * over the database. `http/` is the composition root for the tRPC handler and
 * a small, named set of HTTP-specific endpoint adapters.
 *
 * What is deliberately *not* enforced is a transport boundary around the
 * domain. `league/tasks/` schedules work that posts to Discord, `dares/`
 * announces settlements, and `discord/` in turn drives most of the domain:
 * those directories are simultaneously the domain and its composition root.
 * A `domain must not import a transport` rule would be a redesign proposal,
 * not a description, and this package is in live beta. The feature rules
 * therefore forbid the entry points and features a slice has no import of, and
 * say which way the slices do depend on each other.
 *
 * `league/`, `temporal/` and `scout-client/` have no rule for the whole
 * directory. Each holds a module with a stricter rule of its own, and the
 * harness refuses two boundaries whose layers nest or share a fixture prefix.
 * The same check keeps `voice/` beside `voice-assistant/`, and `explore-match/`
 * beside `explore/`, from both having a boundary, so the first of each pair has
 * an owner rule instead. `architecture-gaps.json` records what stays open.
 *
 * `configuration/` is a target of only the few rules whose layer needs no
 * setting: parsed deployment settings are read during startup by every layer
 * here, so forbidding it widely would forbid the thing it exists for. Note that the
 * layer is `src/configuration/` *and* `src/configuration.ts` — the root module
 * is the bulk of it, and a rule that covered only the directory would let the
 * layer import anything it liked through its own front door.
 *
 * `testing/` never appears in a `to` list. It is fixture and harness code that
 * only test files should use, but dependency-cruiser cruises a `.test.ts` like
 * any other module, so a boundary forbidding it would forbid the tests that are
 * supposed to use it. An owner rule can exempt tests, so that is what guards it.
 *
 * `runtime/` has no boundary of its own, and that is the decision rather than an
 * omission. It is the composition root: it selects the process's runtime role
 * and starts the subsystems that role declares, so it necessarily reaches into
 * nearly every layer, and a `from: "runtime"` rule could only list layers it
 * happens not to touch today. What matters is the other direction — nothing may
 * depend on the composition root, because a module that can ask which role it
 * is running under can grow behaviour the capability table does not describe.
 * Listing it in `layers` is what enforces that: every rule below is written as
 * `everythingExcept(...)`, so a new layer is forbidden by each of them the
 * moment it is named here, and its owner rule names `index.ts` as the one
 * importer. The role *vocabulary* lives in `configuration/`
 * instead, where the leaf rule already keeps it importable by anyone and
 * dependent on nothing.
 *
 * The rules are grouped in `architecture/`. Each group proves its rules with
 * the fixtures in `architecture-fixtures/<group>/`, so that neither the rules
 * nor the fixtures pile up in one file or directory.
 */
export const ruleGroups = { foundations, evidence, features, owners };

export default defineArchitecture({
  boundaries: [
    ...foundations.boundaries,
    ...evidence.boundaries,
    ...features.boundaries,
  ],
  owners: owners.owners,
});
