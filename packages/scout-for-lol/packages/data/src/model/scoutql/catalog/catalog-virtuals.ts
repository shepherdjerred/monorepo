import {
  ALL_CONTEXTS,
  assetVirtualColumn,
  virtualColumn,
  type ScoutQlColumnInfo,
} from "#src/model/scoutql/catalog/catalog-column-types.ts";

/**
 * Every source's computed columns — dimensions, lookups and derivations.
 *
 * Each table mirrors a backend column map in reports/duckdb/column-map.ts
 * exactly: a column offered here that the engine cannot compute passes
 * analysis and then fails at run time, which the catalog tests pin.
 */

// Virtual dimensions mirror backend expr-sql.ts MATCH_VIRTUAL_COLUMNS /
// PREMATCH_VIRTUAL_COLUMNS exactly — expose only what those arms can compute.
export const MATCH_VIRTUALS: ScoutQlColumnInfo[] = [
  virtualColumn(
    "player",
    "varchar",
    "Tracked player (alias in guild scope, Riot ID globally). Filter with player('…').",
  ),
  virtualColumn(
    "provenance",
    "varchar",
    "Where the match came from: 'tracked' (a game Scout ingested for a tracked player or client) or 'crawl' (sampled from the Riot histories of players near tracked games; only global queries without servers read these).",
  ),
  assetVirtualColumn(
    "champion",
    "varchar",
    "Champion display dimension (champion_name).",
    "champion",
  ),
  virtualColumn(
    "patch",
    "varchar",
    "Game patch (major.minor of game_version).",
  ),
  virtualColumn(
    "mode",
    "varchar",
    "What was played, by map and rules: 'Summoner''s Rift' (ranked, unranked and Clash), 'ARAM', 'Arena', …. 'Other' for custom and tournament games.",
  ),
  virtualColumn("outcome", "varchar", "'Win' or 'Loss' (from win)."),
  virtualColumn(
    "surrender_state",
    "varchar",
    "'Early surrender', 'Surrender', or 'Played out'.",
  ),
  virtualColumn(
    "arena_placement",
    "varchar",
    "Arena placement label ('Not Arena' outside Arena).",
  ),
  virtualColumn("map", "integer", "Map dimension (map_id)."),
  // Loadout names, looked up from the bundled Data Dragon snapshot; an id
  // newer than it reads NULL ('unknown').
  assetVirtualColumn(
    "keystone",
    "varchar",
    "Keystone rune name (from perk0).",
    "rune",
  ),
  assetVirtualColumn(
    "primary_tree",
    "varchar",
    "Primary rune tree name (Precision, Domination, …).",
    "rune_tree",
  ),
  assetVirtualColumn(
    "secondary_tree",
    "varchar",
    "Secondary rune tree name.",
    "rune_tree",
  ),
  assetVirtualColumn(
    "summoner1",
    "varchar",
    "First summoner spell name.",
    "spell",
  ),
  assetVirtualColumn(
    "summoner2",
    "varchar",
    "Second summoner spell name.",
    "spell",
  ),
  virtualColumn(
    "spells",
    "varchar",
    "Both summoner spells in name order, e.g. 'Flash + Ignite' — the same pair whichever key it sat on.",
  ),
  virtualColumn(
    "items",
    "varchar",
    "The final six-slot inventory as item names in name order (no trinket), starters, potions and components included. Final inventory, not build order; to name a build, use core_items.",
  ),
  virtualColumn(
    "core_items",
    "varchar",
    "The completed (legendary) items in the final inventory, in name order — a build without starters, consumables, components or boots. Null when the game ended with none; final inventory, not build order.",
  ),
  virtualColumn(
    "boots",
    "varchar",
    "The completed boots in the final inventory, or null.",
  ),
  // Looked up from this participant's team row. Numbers, not dimensions, so
  // they carry a numeric display kind rather than virtualColumn's text.
  {
    name: "team_champion_kills",
    type: "integer",
    description:
      "Champion kills by this participant's whole team in the game (from the team row).",
    displayKind: "count",
    virtual: true,
    contexts: { select: true, where: true, groupBy: false },
  },
  {
    name: "kill_participation",
    type: "double",
    description:
      "Share of the team's kills this participant took part in: (kills + assists) / team champion kills. NULL when the team had no kills.",
    displayKind: "percent",
    virtual: true,
    contexts: { select: true, where: true, groupBy: false },
  },
  {
    name: "lp_change",
    type: "integer",
    description:
      "LP gained or lost with this ranked game, counted from the account's rank before it in the same queue; it adds up across promotions and demotions. Includes games Scout missed since then. NULL when unknown: not ranked, the first recorded rank, or ranks reset in between. Filter by queue, because solo and flex are separate ladders. Only for your own accounts and players in your servers; a query across every match is refused.",
    displayKind: "count",
    virtual: true,
    contexts: { select: true, where: true, groupBy: false },
  },
  {
    name: "win_streak",
    type: "integer",
    description:
      "Games this player had won in a row, up to and including this one; 0 after a loss. Counts every queue and all of the player's accounts, and can begin before the query's time window. Games Scout did not record are skipped. NULL for a remake. Only for your own accounts and players in your servers.",
    displayKind: "count",
    virtual: true,
    contexts: { select: true, where: true, groupBy: false },
  },
  {
    name: "is_personal_best_kills",
    type: "boolean",
    description:
      "Whether this player got more kills than in any earlier game of the same mode that Scout recorded, on any of their accounts. False until 20 earlier games of that mode are recorded, and for mode 'Other'; NULL for a remake. Only for your own accounts and players in your servers.",
    displayKind: "text",
    virtual: true,
    contexts: { select: true, where: true, groupBy: false },
  },
];

export const PREMATCH_VIRTUALS: ScoutQlColumnInfo[] = [
  virtualColumn(
    "player",
    "varchar",
    "Tracked player (alias in guild scope, Riot ID globally). Filter with player('…').",
  ),
  assetVirtualColumn(
    "champion",
    "varchar",
    "Champion dimension (numeric id shown — prematch rows carry no name).",
    "champion",
  ),
  virtualColumn("map", "integer", "Map dimension (map_id)."),
];

/**
 * Team rows carry no match facts of their own, so the engine looks them up.
 *
 * `match_teams` holds only `match_id`, `team_id` and the objective columns —
 * no timestamp, no queue, no version. Every one of those is needed to ask an
 * objective question honestly: "first dragon wins more" is meaningless over a
 * corpus that mixes Summoner's Rift with ARAM, where no dragon exists and both
 * teams land in the same bucket. So the compiler joins one row per match from
 * the participant table and projects these four; the join is keyed on
 * `match_id` and collapsed to one row per match, so it cannot fan a team row
 * out. It is a lookup of the parent row, not a join between two fact sources —
 * ScoutQL plans remain single-source.
 */
export const MATCH_TEAM_VIRTUALS: ScoutQlColumnInfo[] = [
  virtualColumn("outcome", "varchar", "'Win' or 'Loss' (from win)."),
  virtualColumn(
    "side",
    "varchar",
    "'Blue' or 'Red' (from team_id); the raw id for modes that use others.",
  ),
  virtualColumn(
    "game_creation_at",
    "timestamp",
    "When the lobby was created (UTC), from the match this team played.",
  ),
  virtualColumn(
    "queue",
    "varchar",
    "Queue name of the match (solo, flex, aram, …); NULL for unmapped queues.",
  ),
  virtualColumn(
    "patch",
    "varchar",
    "Game patch (major.minor) of the match this team played.",
  ),
  virtualColumn("map", "integer", "Map dimension (map_id) of the match."),
];

/** A ban row reads the same looked-up match facts as a team row, plus a champion name. */
export const MATCH_TEAM_BAN_VIRTUALS: ScoutQlColumnInfo[] = [
  assetVirtualColumn(
    "champion",
    "varchar",
    "Banned champion's name, from Scout's champion registry ('No ban' for an unused slot).",
    "champion",
  ),
  ...MATCH_TEAM_VIRTUALS.filter((column) => column.name !== "outcome"),
];

/**
 * What a frame reads from its participant and team, plus per-minute derivations.
 *
 * A frame is a snapshot of one player at one minute; champion, position,
 * team, result and match time come from that player's participant row, as
 * the backend's frame column map looks them up. The two gold differences are
 * computed against the other team, and against the same position on it.
 */
/**
 * An event's player is its actor — killer, buyer or ward placer — looked up
 * from the participant row. The flags are computed across the match's
 * events, as the backend's event column map does.
 */
export const TIMELINE_EVENT_VIRTUALS: ScoutQlColumnInfo[] = [
  virtualColumn(
    "player",
    "varchar",
    "The player who acted — got the kill, bought the item, placed the ward. Filter with player('…').",
  ),
  assetVirtualColumn(
    "champion",
    "varchar",
    "Champion the acting player was on.",
    "champion",
  ),
  {
    name: "champion_id",
    type: "integer",
    description:
      "Numeric id of the acting player's champion (compare with champion('Name')).",
    displayKind: "count",
    asset: "champion",
    virtual: true,
    contexts: { select: false, where: true, groupBy: false },
  },
  virtualColumn(
    "team_position",
    "varchar",
    "Position the acting player was assigned.",
  ),
  virtualColumn(
    "game_creation_at",
    "timestamp",
    "When the lobby was created (UTC), from the match.",
  ),
  virtualColumn(
    "queue",
    "varchar",
    "Queue name of the match (solo, flex, aram, …).",
  ),
  virtualColumn("patch", "varchar", "Game patch (major.minor) of the match."),
  virtualColumn("map", "integer", "Map dimension (map_id) of the match."),
  {
    name: "minute",
    type: "integer",
    description: "Whole minutes on the game clock when the event happened.",
    displayKind: "count",
    virtual: true,
    contexts: ALL_CONTEXTS,
  },
  {
    name: "is_first_of_kind",
    type: "boolean",
    description:
      "Whether this is the first event of its type and monster or building type in its match — the first dragon, the first baron, the first tower. Decided over the whole match, whatever else is filtered.",
    displayKind: "text",
    virtual: true,
    contexts: { select: true, where: true, groupBy: true },
  },
  {
    name: "killer_team_won",
    type: "boolean",
    description:
      "For a monster kill, whether the team that took it won the game.",
    displayKind: "text",
    virtual: true,
    contexts: { select: true, where: true, groupBy: true },
  },
  {
    name: "assist_count",
    type: "integer",
    description: "Players credited with an assist on this event.",
    displayKind: "count",
    virtual: true,
    contexts: { select: true, where: true, groupBy: false },
  },
  {
    name: "is_solo_kill",
    type: "boolean",
    description:
      "A champion kill by a player with no assists; executions are not solo kills.",
    displayKind: "text",
    virtual: true,
    contexts: { select: true, where: true, groupBy: true },
  },
];

export const TIMELINE_FRAME_VIRTUALS: ScoutQlColumnInfo[] = [
  virtualColumn(
    "player",
    "varchar",
    "Tracked player (alias in guild scope, Riot ID globally). Filter with player('…').",
  ),
  assetVirtualColumn(
    "champion",
    "varchar",
    "Champion the player was on (from their participant row).",
    "champion",
  ),
  // Present so champion('Name'), which expands to champion_id, works here.
  {
    name: "champion_id",
    type: "integer",
    description:
      "Numeric id of the champion the player was on (compare with champion('Name')).",
    displayKind: "count",
    asset: "champion",
    virtual: true,
    contexts: { select: false, where: true, groupBy: false },
  },
  virtualColumn(
    "team_position",
    "varchar",
    "Position the player was assigned (TOP, JUNGLE, MIDDLE, BOTTOM, UTILITY).",
  ),
  virtualColumn(
    "outcome",
    "varchar",
    "'Win' or 'Loss' for the player's team in that game.",
  ),
  virtualColumn("side", "varchar", "'Blue' or 'Red' (from the player's team)."),
  virtualColumn(
    "game_creation_at",
    "timestamp",
    "When the lobby was created (UTC), from the match.",
  ),
  virtualColumn(
    "queue",
    "varchar",
    "Queue name of the match (solo, flex, aram, …).",
  ),
  virtualColumn("patch", "varchar", "Game patch (major.minor) of the match."),
  virtualColumn("map", "integer", "Map dimension (map_id) of the match."),
  {
    name: "minute",
    type: "integer",
    description:
      "Whole minutes on the game clock at this frame: WHERE minute = 10 for the ten-minute mark.",
    displayKind: "count",
    virtual: true,
    contexts: ALL_CONTEXTS,
  },
  {
    name: "creep_score",
    type: "integer",
    description:
      "Lane minions plus jungle monsters killed so far at this frame.",
    displayKind: "count",
    virtual: true,
    contexts: { select: true, where: true, groupBy: false },
  },
  {
    name: "team_gold_diff",
    type: "integer",
    description:
      "The player's team's total gold minus the other team's, at this frame. NULL outside two-team modes.",
    displayKind: "count",
    virtual: true,
    contexts: { select: true, where: true, groupBy: false },
  },
  {
    name: "lane_gold_diff",
    type: "integer",
    description:
      "The player's total gold minus their lane opponent's (same position, other team), at this frame. NULL without an assigned position.",
    displayKind: "count",
    virtual: true,
    contexts: { select: true, where: true, groupBy: false },
  },
];
