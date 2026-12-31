import { defineArchitecture } from "@shepherdjerred/architecture";
import { foundations } from "./architecture/foundations.ts";
import { gamedata } from "./architecture/gamedata.ts";
import { model } from "./architecture/model.ts";
import { surfaces } from "./architecture/surfaces.ts";

/**
 * `@scout-for-lol/data` is the shared vocabulary: schemas, the ScoutQL v2
 * language, the Data Dragon catalogue and static League data.
 *
 * From the bottom up:
 *
 * - `foundations`: leaves, then `model/core/` and `model/riot/`, the words
 *   every other schema is written in.
 * - `gamedata`: raw Riot documents, the committed static data and the tooltips
 *   and tips generated from it. None of it knows a Scout feature.
 * - `model`: one slice per feature. ScoutQL builds on reports, and reports on
 *   competitions, never the other way round.
 * - `surfaces`: customs, the desktop client's contracts, examples and barrels.
 *
 * These pairs import each other, so no rule orders them: `model/core/` with
 * `model/riot/`, `data-dragon/` with `model/riot/`, `game-facts/` with
 * `tips/`, and `seasons.ts` with `rank-resets/`. `model/reports/` and `scout-client/` do too, for the coach context
 * and the Explore turn. Each of these layers is still limited to its partner and
 * the layers below it.
 *
 * Each rule lists what its layer may import, so a new directory is forbidden
 * until a rule allows it. The fixtures in `architecture-fixtures/<group>/`
 * prove that each rule in that group can fail.
 *
 * Not expressible here: a rule from `model/` itself, because it contains the
 * slices that have rules of their own. Cross-package edges are invisible too,
 * because the cruise only follows this package's own tree.
 */
export const ruleGroups = { foundations, gamedata, model, surfaces };

export default defineArchitecture({
  boundaries: Object.values(ruleGroups).flatMap((group) => group.boundaries),
  owners: surfaces.owners,
});
