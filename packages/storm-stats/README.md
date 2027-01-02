# `@shepherdjerred/storm-stats`

Plan-style Minecraft player, session, combat, retention, and custom gameplay analytics service for **The Storm** (`tsmc`).

## Listener Architecture

`storm-stats` isolates public traffic, staff diagnostics, verified profile reads and cluster-internal event ingestion onto separate TCP listeners inside one single-writer SQLite process:

| Listener               | Default Port                       | Exposure                                      | Capabilities                                                                                                                                                                                                                                             |
| ---------------------- | ---------------------------------- | --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Public HTTP + SPA      | `7420` (`PORT`)                    | Cloudflare Tunnel (`stats.ts-mc.net`)         | Read-only `/api/v1/*` (`viewer.role = "public"`), `/healthz`, `/readyz`, `/metrics`, React SPA. Never mounts `/api/staff/*` or `/api/v1/ingest`, and omits `staff` summaries from player rows.                                                           |
| Staff Admin HTTP + SPA | `7421` (`STORM_STATS_ADMIN_PORT`)  | Tailscale Ingress (`storm-stats`)             | Full `/api/v1/*` (`viewer.role = "staff"`, unaffected by `storm-stats-public-enabled`), `/api/staff/*` (GeoIP/join-address network analytics, connection bounces, player segment query builder, per-player history overlay, raw player JSON), React SPA. |
| Internal Ingest        | `7422` (`STORM_STATS_INGEST_PORT`) | Cluster-only (`minecraft-tsmc` NetworkPolicy) | `GET /healthz` and `POST /api/v1/ingest` authenticated via constant-time `Authorization: Bearer <STORM_STATS_INGEST_TOKEN>` check (`2 MiB` max body, Zod `IngestBatchSchema` validation, idempotent `processed_events` ledger).                          |
| Verified owner data    | `7423` (`STORM_STATS_OWNER_PORT`)  | Storm Forum web pod only                      | `GET /api/owner/social/:uuid` returns mutual friends and time together. `GET /api/owner/connection/:uuid` returns connection history. XenForo supplies the signed-in user's current verified Minecraft UUID.                                             |

## Exploring Stats

The overview starts with the live roster and server status. The comparison opens the last seven full Pacific days alongside the seven before them. Its date picker and selected metric or day are encoded in the link. The retention panel covers four join weeks through the selected end date.
On **Explore**, pick a day or a return window to see the players included in that measure. Copying a link fixes the dates. Daily data, cohorts and the visible player page can be downloaded as CSV.

On **Server**, connection history shows recorded timeouts and distinct players
affected alongside sampled ping and tick rate. A player can have several
timeouts in one period. Selecting a time opens the existing five-minute
sample. Legacy timeout records group game keepalive and network timeouts.

On a verified player's own profile, **Connection** shows recorded ping, visit
outcomes and a comparison with measured players on the same platform when
enough data is available. XenForo resolves the current verified Minecraft
account for each request through the private owner listener.

On **Staff → Network & Geo**, **Connection reports** opens the game-side
evidence for a timeout by recent report or code. Staff can inspect the
preceding 90 seconds, including matched replies, unanswered checks, queued
chunks and uncompressed game packet sizes. Reports expire after seven days.
The code identifies a report within the staff listener. The report does not
include packet contents or a remote address.
Exact day returns use the Pacific date after first joining. Week +1 begins on the next Monday.
Only observed windows contribute to complete return rates. The activity table labels weeks in progress and leaves future rates pending.
Current town membership and quest progress describe today's snapshot. They cannot establish when a player joined a town or whether a quest caused a return.

**Acquisition** reports production landing page views, address copies and game connections independently.
Stats reads at most 90 Pacific days of anonymous daily counts from Analytics. It sends no profile identifiers or filters.
The game buckets existing join addresses into an allowlist and groups all other values as unattributed.
Only staff tools may select or view raw connection records. **Community** shows server-wide friendship totals and same-world overlap.
Only the linked player can see their friends and co-play details.

The Paper exporter checks the ingest capabilities before sending new insight events.
Feature metrics cover allowlisted successful gameplay actions since collection began.
Daily wealth uses the last observed Pacific snapshot for each player. The crystal price comparison weights materials present in both 28-day windows by their earlier quantities. Missing trade or balance history stays unmeasured.

Each trade in `shop_trades` has the `shop_id` it was made at, which matches `shop_listings`. It is null for catalog trades, which have no shop, and for trades the game hasn't sent again yet: once the capabilities answer `tradeShops: true`, the game sends every trade from the first one, a page at a time, and a repeat only fills in the shop.

A player with no known name is left out of public leaderboards before they are
ranked and limited, so positions have no gaps, and out of the public player
directory. Server totals still count them, and the staff directory lists them.

## Bootstrap Environment & Feature Flags

Bootstrap environment variables carry only listener addresses, storage paths, and credentials:

- `HOST` — bind address (default `"0.0.0.0"`)
- `PORT` — public HTTP + SPA port (default `7420`)
- `STORM_STATS_OWNER_PORT` enables the forum-only listener. It must have a separate port and a policy permitting only the forum web pod.
- `STORM_STATS_ANALYTICS_ORIGIN` is the Analytics ingest service origin for aggregate web counts. Without it, only the web metrics are unavailable.
- `STORM_STATS_ADMIN_PORT` — optional Tailscale staff HTTP + SPA port (e.g. `7421`; disabled when unset)
- `STORM_STATS_INGEST_PORT` — optional internal ingest port (e.g. `7422`; disabled when unset)
- `STORM_STATS_INGEST_TOKEN` — required when `STORM_STATS_INGEST_PORT` is set (minimum 24 characters)
- `STORM_STATS_DATABASE_PATH` — SQLite path (`:memory:` by default in dev/tests, `/var/lib/storm-stats/storm-stats.sqlite` in production)
- `STORM_STATS_SEED_DEMO` — `"1"` / `"true"` populates deterministic 90-day demo data on an empty database for local development
- `FEATURE_FLAGS_MODE` — `"flags"`, `"static"`, or `"disabled"`

Operational behavior is resolved via `@shepherdjerred/config` and `@shepherdjerred/feature-flags` (`flag -> env -> default`):

- `storm-stats-ingest-enabled` (`STORM_STATS_INGEST_ENABLED`, default `true`) — returns `503` on `/api/v1/ingest` when `false` so `TheStorm` retains events in its durable SQLite outbox.
- `storm-stats-public-enabled` (`STORM_STATS_PUBLIC_ENABLED`, default `true`) — returns `503` on public `/api/v1/*` (except `/api/v1/viewer`) when `false` while keeping the Tailscale staff listener operational.
- `storm-stats-redesign-enabled` (`STORM_STATS_REDESIGN_ENABLED`, default `false`) — gives public visitors the redesigned site. See [Two clients](#two-clients).

## HTTP Endpoints

### Public & Staff Read API (`/api/v1/*`)

- `GET /api/v1/explore/summary` serves the overview with period totals, daily comparisons and aggregate cohorts.
- `GET /api/v1/explore` compares adjacent Pacific date ranges of 1–90 days with optional platform, activity, cohort and milestone filters. Community and acquisition accept only server-wide breakdowns.
- `GET /api/v1/players/:id/history` filters session starts by Pacific dates, platform, world and mode and returns 25 visits per page.
- `GET /api/v1/server-health/sample?at=<ISO timestamp>` loads an exact sample with world load, five-minute session latency percentiles and grouped endings. The charts share a timestamp with the URL when pinned.
- `GET /api/v1/viewer` — `ViewerInfo`
- `GET /api/v1/overview` — `ServerOverviewResponse` (`24h`/`7d`/`30d` rolling KPIs, 30-day Pacific daily series, Plan Activity Index groups, world/mode shares, recent sessions)
- `GET /api/v1/trends` — `OnlineActivityResponse` (180-day series, 168-cell Pacific punchcard, 730-day calendar, Monday retention cohorts `week1`/`week2`/`week4`, first-session engagement, new-player journey). Not named `/api/v1/activity`: EasyPrivacy blocks first-party requests matching `/api/v1/activity|`.
- `GET /api/v1/players` — `PlayersDirectoryResponse` (`search`/`q`, `sort`, `order`, `activityGroup`/`group`, `platform`, `online`, `town`, `page`, `pageSize`)
- `GET /api/v1/players/:id` — `PlayerProfileResponse` by UUID or case-insensitive player name
- `GET /api/v1/pvp` — `PvpOverviewResponse` (PvP/PvE combat, levelled mob slayers, boss slayers, survival streaks)
- `GET /api/v1/gameplay` — `GameplayOverviewResponse` (legacy overview)
- `GET /api/v1/progression` — `ProgressionOverviewResponse` (148 custom + vanilla advancements, 11 skills, 5 tracks, Storm Shards forge hall of fame, 32 spells, quests/collections/reputations, vanilla milestones)
- `GET /api/v1/economy` — `EconomyOverviewResponse` (crystal supply, daily ledger faucets/sinks, `/baltop`, Chest Shop 30d market pulse, towns/camps/heritage with LiveMap coords, Stargate networks, Creative plots & star ratings)
- `GET /api/v1/minigames` — `MinigamesOverviewResponse` (Search & Destroy career/24 kits/31 maps/recent matches/TrueSkill bots, Mob Arena & Survival Arenas)
- `GET /api/v1/minigames/rwf/matches/:id` — `RwfMatchDetailResponse` (per-match full player scoreboard)
- `GET /api/v1/minigames/duels` — public matches, fighter records, kit and arena breakdowns, weapon damage and hit locations. Both Games and Minigames use the same read model. Filter by `player` and optional `opponent` UUID, `court`, `format`, `gear`, `kit` and inclusive Pacific dates `from` and `to`. History uses 12 matches per `page`.
- `GET /api/v1/minigames/duels/:id/events` — first 4,000 combat events, loaded when a match expands. Only this timeline and the location charts use the capped stream. Combat totals cover the entire duel. The plugin waits for the `duelMatches` capability before sending `duel_match_completed`. Private matches stay on the game server. A player reset removes affected matches, including their timelines.
- `GET /api/v1/server-health` — `ServerHealthResponse` (`?window=24h|7d|30d`: TPS, MSPT, chunks, entities, JVM heap, Windmill Altar weather, per-world live table)
- `GET /api/v1/heads/:hash.png` — a player's skin PNG, served same-origin (see Player Heads)
- `GET /api/v1/map-pictures` — overhead pictures of each world and town with their block bounds (see Map Pictures)
- `GET /api/v1/map-pictures/:hash.webp` — one of those pictures
- `GET /api/v1/world-changes` — `WorldChangesResponse` (`?window=24h|7d|30d`, default `7d`: world changes counted by from/to world, cause and travel route, totals, unexpected changes by anomaly, Pacific daily series). Aggregates only; no player identities.
- `GET /api/v1/protection-denials` — `ProtectionDenialsResponse` (same `window`: refused actions counted by action, reason, land and their combination, Pacific daily series).

### Staff-Only Diagnostics (`/api/staff/*`, `:7421` only)

The public site's Moderation page uses the XenForo session and the forum's
dedicated permission-checked proxy for every evidence request. Its backend
reads these endpoints from the private staff listener. Requests and responses
are not cached; the public listener does not expose the data. The page is
read-only and moderation actions remain in the game.

- `GET /api/staff/moderation` — recent Safety and moderation records
- `GET /api/staff/players/:id/moderation` — a player's records, client brands,
  current moderation standing, lifetime mining and recent diamond mining samples
- `GET /api/staff/evidence/:event/chunks/:chunk` — bounded part of an archived
  large Safety record; unavailable until every source chunk has arrived. A
  record past the 30-day limit answers `{ "expired": true, ... }` and says where
  to look in the game

### Staff record retention

Safety records are kept for 30 whole UTC days. Bans, kicks, warnings and mutes
have no limit. The Moderation page shows only the newest 200 records. The game
keeps every original. `/safety search <player> before:<date> [text]` shows the 20
newest matches from before a UTC date, and the command for the next older page.
`/history <player>` shows the 10 newest bans, unbans, kicks and warnings, and
leaves out mutes.

The Temporal schedule `storm-staff-retention` runs daily and calls
`POST /api/v1/staff-records/retention` on the ingest listener until no page is
left. Each call counts at most 500 expired records, or deletes at most 100 in one
short transaction, so events are accepted between calls. Repeating a call or a whole run is harmless.
The `storm-stats-staff-retention-mode` flag is fetched from Flags on every call.
If Flags can't be reached, the call runs as `report`:

| Value              | Effect                                                  |
| ------------------ | ------------------------------------------------------- |
| `off`              | Nothing is examined                                     |
| `report` (default) | Counts expired records and their dates; changes nothing |
| `delete`           | Removes them                                            |

A record that arrived in chunks loses its chunks in the same transaction. Its
detail endpoint then answers "Not found" instead of "expired", because the event
ledger lists the chunks and not the record.

SQLite reuses the freed pages for new records. The file doesn't shrink.

All access to `staff_records` goes through `src/server/staff-records/records.ts`, which
never joins another table, so the table can move to its own database file.
Ingest still writes it in the same transaction as the event ledger.

Client brands are self-reported, not a complete mod list. Mining time is
estimated from intervals between eligible block breaks, capped at 30 seconds
per interval; the 7-day rate divides diamond ore blocks by that estimate.
Creative, minigame and non-survival-world activity is excluded. Recently
observed player-placed ore is excluded; placements from before a server restart
may be unknown. Small samples, abilities and mining styles can make rates
misleading; they do not prove cheating. Lifetime mining totals are separate
vanilla snapshots and include all recorded modes.

The game-side exporter backfills retained Safety and moderation journals, then
continues sending new records through its durable Stats outbox. Data that the
source did not retain cannot be reconstructed. Stats retains replicated
records until they expire or a source-specific account reset; reset markers remove the
corresponding data, including affected actor records, and suppress late events
using each source's transaction-ordered sequence watermark rather than event
timestamps. Mutes known only from current state are recorded as observations, not
as historical start times. Current ban and mute standing comes from periodic
snapshots of the game services, separately from the audit history. A missing,
unavailable, or over-30-minute-old source is shown as unknown; account resets
invalidate older snapshots until refreshed. External bans outside those services
are not represented.

The moderation list uses bounded summaries; the full original JSON for each
record is available a part at a time. Large Safety records are transmitted
and stored in bounded chunks. No chunks are exposed
until all source chunks have arrived, and resets remove pending chunks as well
as completed records. The evidence endpoints remain behind XenForo permission
checks rather than a presentation-only flag.

- `GET /api/staff/world-changes/unexpected` — `StaffUnexpectedWorldChangesResponse` (`?window=24h|7d|30d`, default `7d`): the newest 200 world changes the server flagged as unexpected, with player, from/to world, cause, route, saved Nether origin and anomaly. Not cached.
- `GET /api/staff/network` — `StaffNetworkResponse`
- `GET /api/staff/bounces` — `StaffBouncesResponse`
- `GET /api/staff/query` — `StaffQueryResponse` (`search`, `activityGroup`, `platform`, `primaryGroup`, `countryCode`, `joinAddress`, `town`, `minActiveHours`, `maxActiveHours`, `minSessions`, `minActivityIndex`, `seenWithinDays`, `registeredWithinDays`, `hasBounces`, `online`, `sort`, `order`, `limit`)
- `GET /api/staff/players/:id` — `StaffPlayerOverlayResponse`
- `GET /api/staff/players/:id/raw` — raw player audit JSON

## New-Player Journey

Player snapshots carry two journey fields defined in `contracts/ingest-v1.json`:

- `resources` (`playerResourceFields`) — lifetime vanilla-statistic counts the plugin reads from world stat files, so past players are backfilled: items picked up or crafted (`food`, `logs`, `cobblestone`, `coal`, `iron`, `diamonds`), items crafted (`craftingTables`, `stonePickaxes`, `ironSmelted` furnace ingots, `ironPickaxes`), `bedSleeps`, and block `interactions`. `null` means the plugin had no vanilla stats for the player. Stored as the latest snapshot per player in `player_resources`.
- `journey` (`playerJourneyFields`) — non-null when the server tracks Spawn departure for the player; `leftSpawnAt` is the first time they were seen in a survival world outside Spawn. Stored in `player_journey`: `tracked_since` is the earliest `capturedAt` that carried a journey and `left_spawn_at` the earliest reported departure. Both only move earlier, whatever order snapshots arrive in.

Plugin builds that predate these fields omit both keys; ingest treats a missing key like `null`, so storm-stats can deploy before the game server.

Player snapshots also carry `firstPlayedAt`, the game server's first-join time for the player (`null` when the server has none; older plugin builds omit it). The plugin's startup backfill sends a snapshot for every player with saved stats, including players who never had a recorded session, so ingest lowers `players.first_seen_at` to `firstPlayedAt` instead of treating the capture time as a first visit. Without it, backfilled veterans would count as new players.

The Activity page's **New Player Journey** panel groups players by first session (`players.first_seen_at`, Pacific days) into last 30 days, last 90 days, and all time, excluding monitor bots. Each milestone shows how many players ever reached it, in any order. The denominator is explicit per step: **Left Spawn** counts only players first seen on or after the earliest `tracked_since`, block and resource steps count players with a vanilla-stats or resources row, **Set a home** counts players with world extras, and **Joined a town** counts players with a gameplay snapshot. Three tiles show the median and p75 of blocks mined, blocks placed, and interactions across the cohort.

## World Travel & Protection

`world_change` events record every completed world change of a human player: the from and to world buckets, the cause, the server travel route (`null` for natural travel such as portals), the overworld the player last entered the shared Nether from (`netherOrigin`), and whether the server flagged the change as unexpected (`unexpected` is true exactly when `anomaly` is set). `protection_denials` events carry refused-action counts per (action, reason, land) that the server aggregates over a window of about five minutes; `occurredAt` is the window end and dates the counts. The reason names the rule that refused (`protectionReasons` in the contract); `cancelled` is accepted only for batches from plugin builds before the towns module counted its own pickup and transfer refusals, and for the rows they stored.

Both are stored one row per event (`world_changes`) or per event row (`protection_denials`, keyed by event, action, reason and land). The `processed_events` ledger applies each event once, so a replayed batch never double counts. The Server Health page shows the public aggregates for its selected window; per-player unexpected changes are only on the staff listener.

## Gameplay Totals

`game_counters` events carry anonymous totals: how often something (`key`, `subkey`) happened in a world during one UTC hour. The first is launch tower flights by tower. The game owns the list of keys (`GameCounter` in The Storm's core), so a new counter needs no contract or schema change here.

- **No players or places:** the event has no player, name or position field. Subkeys are words the game declared in code. The contract pattern refuses UUIDs and coordinates, but it can't recognize a name, so the game must never declare player text.
- **No double counting:** counts add to their hour in `game_counters`. The `processed_events` ledger applies each event once, in the same transaction.
- **Bounded rows:** each counter has a subkey limit in the game. Counts past it, or with an undeclared subkey, arrive as `other`.
- **Tracked since:** `stats_collection_coverage` has a `counter:<key>` row. `tracked_since` is when the game began counting, and `updated_at` is the time up to which every count has arrived. No row means the counter is not collected, which is different from zero.

The game sends these only after `GET /api/v1/ingest/capabilities` answers `gameCounters: true`. Until then it keeps the counts in its own database, so either side can deploy first.

## Refused Snapshot Sections

Each snapshot section in a batch is checked on its own (`src/server/ingest/sections.ts`): `playerSnapshots` (one player at a time), `onlinePlayers`, `towns`, `health`, `economy`, and the domain sections such as `shopMarket` and `rwfMaps`. An invalid one is left out, what was stored for it stays, and the events and other sections are stored. If a snapshot's own fields are wrong, all of that snapshot is left out. A health sample needs the online count, so it is skipped when `onlinePlayers` is refused.

Each refusal is logged as `storm-stats ingest section refused`, counted in `storm_stats_ingest_refused_sections_total{section}`, named in the reply's `refusedSections`, and raises `StormStatsSectionRefused`. The reply is still 200, because sending the same section again can't help. An invalid event or batch envelope still gets a 400.

## Economy Flows

A server snapshot's `dailyFlows` are the crystals paid by and to the server on each of the last 30 UTC days. The game groups them by the 15 labels in `economyFlowReasons`, because ledger reasons carry ids and names and could pass any limit. That is at most 450 rows, and `maxEconomyFlows` is 2,000; a test in the plugin fails if the labels outgrow it.

A newer snapshot replaces its whole 30-day window in `economy_daily_flows`, including days that no longer have a payment. An older one that arrives late only fills days with no rows. Days from before the grouping keep their original reasons.

## Game Details

Thirteen event types carry details the snapshots don't: `town_details` (roster, roles, land and nations), `town_days` (claims and joins per day), `player_specializations`, `track_promotions`, `player_mining` (blocks mined by type), `shop_listings`, `seasonal_calendar`, `seasonal_result`, `town_visits`, `shared_play_optins`, `rwf_kills`, `item_recipes` and `player_reset`. Their schemas are in `src/shared/ingest-details.ts`; tables and ingest are in `src/server/details/`. Contract and tables came first: the game sends only `player_reset` until each collector is added.

- **Complete sets:** `town_details`, `shop_listings`, `seasonal_calendar`, `shared_play_optins` and `item_recipes` hold everything and replace what was stored. One older than the stored set is ignored. The other types hold only new or changed rows.
- **Daily rows store changes:** `daily_skill_levels` and `daily_mining` have a row only on Pacific days when a value changed. A missing day means the same as the row before it, not zero. `daily_skill_levels` comes from the `skills` of player snapshots, so it needs no event.
- **Tracked since:** each stream has a row in `stats_collection_coverage`. No row means it is not collected.
- **Player reset:** `/reset` sends `player_reset`. It deletes the player from every table in `PLAYER_TABLES` (`src/server/details/player-reset.ts`), and rows observed at or before the reset are refused if they arrive later. A promotion or kill is judged by its own time, not the event's. After a reset the game sends every detail again, so complete sets regain a player who is still in them. Add each new per-player table there; a test reads the schema and fails if one is missing. Tables older than this section are not cleared by it.
- **Town visits:** how many different non-members visited each town in a Pacific week. Someone counts after 30 to 60 seconds in the town, so flying over doesn't. Camps aren't counted, since most are one person's home. The game never sends a town with fewer than `minTownVisitors` (5), and a lower number is refused, because it could give away who came: no row means "fewer than 5", not zero. A week that isn't over is refused too, so nobody can watch a count rise, and the first numbers appear after the first Sunday. The game knows who visited only until the week ends, then keeps the number.
- **Rivals and plays most with:** `shared_play_optins` lists who turned it on. It is off for anyone not listed. Show two players together only when both are. Player pages show it as kills each way in Search and Destroy since records began, and as hours in the last 30 days that both were playing in the same world, not counting Hearthland (Spawn), arenas, matches or time away. That read is never cached.
- **Search and Destroy kills:** `rwf_kills` has one row per death in a finished match, for showing who beat whom. The victim or killer can be a bot, which the match log doesn't identify, and `killer_kind` is `none` when nobody was credited. Kills naming an excluded player are not stored, so a match can have fewer rows than deaths.
- **Event results:** `seasonal_result` has one row per event and starting year, for each occurrence since 2026 that someone took part in. `milestones` are all the goal or hunt tiers configured for the activity, reached or not; a tier has paid out only once `total` reached it. Contest places up to `prizedPlaces` won a prize; equal scores share a place. The first result with `complete: true` is kept for good, because the game describes past events with its current settings: a later rename or new goal must not rewrite an old year. It arrives within about an hour of the event ending, or later if the game couldn't read every player's name, because a missing name would lose that player's place for good. If an event is removed from the game's settings before then, its last running result stays.
- **Resets and event results:** while an event runs, a reset player leaves both the totals and the standings. Once it is complete, only their standing goes: the totals and participant count still include them, and the next player moves up a place in the list, although the prize was paid to the player who left. The same gap appears when a player has no known name or is excluded.
- **Recipes:** `item_recipes` has what plain items are made from, read from the running server once at startup so no game data is kept in this repository. It covers crafting, furnaces, stonecutters and smithing upgrades. Brewing, armor trims, dyeing and other recipes whose result depends on what goes in are left out, and so is any recipe that makes or needs an item with a name, enchantment or other data. Blast furnace, smoker and campfire recipes are left out because furnaces have the same ones.
- **Not included:** positions of players, homes and deaths, who visited where, and towns in historical custody.

`arena_run_completed` can also carry details of a Settlement or Rustworks run: how it ended, the districts opened, and per player the round reached, emeralds earned and spent, box pulls, upgrades and causes of death. `runId` is the run's own id, so a run sent again replaces itself. Columns are null for runs without them.

The game sends detail events only after `GET /api/v1/ingest/capabilities` answers `details: true`. It must wait for `arenaRunDetails`, `townVisits`, `sharedPlay`, `rwfKills`, `seasonalResults` and `recipes` before it sends run details, `town_visits`, `shared_play_optins`, `rwf_kills`, `seasonal_result` and `item_recipes`: a build without them refuses those events. A game server without them leaves the tables empty, so either side can deploy first. A town's `claimLimit` (the most chunks the game lets it hold now, staff grants included) waits for `townClaimLimits: true` in the same way, and is null in `town_details` until then.

A Stargate network's `gateOwners` (each owner's number of gates and newest build time) waits for `gateOwners: true` in the same way. It is kept in `stargate_gate_owners` for counting only: owner UUIDs never appear in a public answer. `stargate_networks.gate_owners_known` is 0 when the game sent no list, which means unknown, not zero.

## Player Heads

Player snapshots carry `skinTextureHash` (`playerSnapshotFields`): the Mojang texture id of the player's skin, lowercase hex, 16-64 characters. `null` means no custom skin is known, so the site draws its generated avatar; that is the intended display, not a fallback. Plugin builds that predate the field omit the key. Only a non-null hash updates `players.skin_texture_hash`, so an absent key or a `null` never erases a known skin, and an out-of-order snapshot never rewinds it.

Every response row that carries a player UUID also carries `skinHash` (`killerSkinHash`, `victimSkinHash` and `ownerSkinHash` for those UUIDs), resolved by the single lookup in `src/server/queries/skin-hashes.ts`. Rows that only have a name carry none and keep the generated avatar.

`GET /api/v1/heads/<hash>.png` serves the PNG on both listeners. The first request fetches `https://textures.minecraft.net/texture/<hash>` once (single flight per hash, 5 s timeout, 64 KiB cap, PNG signature and 64x64 or 64x32 size check from the IHDR chunk) and stores it in `skin_textures`; every later request is answered from SQLite with `Cache-Control: public, max-age=31536000, immutable`. Only a hash some player row reports is ever fetched, so the route is not an open proxy. A malformed hash is `400`, a texture Mojang does not have is `404`, and an unusable upstream answer is `502`; failures are remembered in memory for ten minutes so a bad hash cannot hammer Mojang. The path avoids words content blockers match (EasyPrivacy blocks things like `/api/v1/activity|` and avatar or tracking names) and was checked against all uBlock Origin Lite rulesets.

The Content Security Policy is unchanged (`img-src 'self' data:`). The client draws the head as a CSS background of that same-origin URL, twice: the face at texel (8, 8) and the hat layer at (40, 8), scaled so one texel is an exact whole number of pixels with `image-rendering: pixelated`. Height is `auto` and both offsets are lengths, so legacy 64x32 skins line up like 64x64 ones with no server-side image processing.

The pod reaches `textures.minecraft.net` through the `storm-stats-app-netpol` egress rule (TCP 443 to `MOJANG_TEXTURES_CIDR`, shared with BlueMap's rule in `packages/homelab/src/cdk8s/src/misc/mojang-textures.ts`, which also says how to refresh it). With `STORM_STATS_SEED_DEMO=1` the heads are original, generated demo skins and nothing leaves the process.

## Map Pictures

The daily Temporal schedule `storm-map-pictures` draws an overhead picture of each world and a close-up of each town from the public LiveMap's tiles, and stores them in the `map_pictures` table. The `storm-map-pictures-enabled` flag turns the job off; stored pictures stay available. Pages use them from this address because the Content Security Policy allows only same-origin images.

`GET /api/v1/map-pictures` answers `{ "pictures": [...] }`. A world has the id `world-<map>`. For a town, match `kind: "town"` and `name`, since the other endpoints identify towns by name; its id `town-<UUID>` survives a rename. Each entry has a `url`, `width`, `height`, `capturedAt`, and `bounds` in blocks. A pin at `x`, `z` goes `(x - minX) / (maxX - minX)` across and `(z - minZ) / (maxZ - minZ)` down. A town that holds no land has no entry.

Town pictures have one pixel per block, so scale them up with `image-rendering: pixelated`. The `url` contains the picture's hash and is cached for a year. A replaced picture's old `url` answers `404`, so take it from a fresh list; the list is sent with `Cache-Control: no-cache`.

The job reads and writes through the ingest listener with `STORM_STATS_INGEST_TOKEN`: `GET /api/v1/map-pictures` adds the source digest and coverage it compares, `PUT /api/v1/map-pictures/:id` replaces one picture in a single statement, and `DELETE` removes a town that no longer exists. `PUT` refuses anything but a WebP of the stated size.

## Interface

The SPA is the `stats` surface of the shared Storm theme (`@shepherdjerred/storm-theme`), with the same masthead, tab navigation, footer appearance picker and mobile drawer as the forum and docs. `index.html` holds that static chrome; its theme options and initial logo come from the theme catalog at build time (`vite.config.ts`). React renders the section links into the header's sub-nav bar, the theme's `.stormSiteBreadcrumbs` trail of ancestors (Stats, then Players on a profile; the page title names the current page) into the slot above `main` on every page but the home page, and the active page into `main.stormSiteMain`. Like the forum, `main` holds two panels: each page's title block (`PageHeader`) in its own title panel, then the page panel (`#root`). On phones (650px and narrower) the sub-nav bar is hidden, as the forum hides its section links, and the same section links (plus the staff ones on the staff listener) appear under the Stats row of the navigation drawer: the build passes the sections to the theme's `renderSiteNavigation` (`sections`), and the client marks the current one, shows the staff ones only to staff, and follows them in-app. Page titles follow the forum's `{Page} | The Storm`; the server writes the requested route's title into the HTML shell, so the tab is named before the client script runs. The stylesheets in `src/client/styles/` alias the stats tokens to the theme's `--storm-*` palette. `public/storm` links to the theme's assets.

Appearance preferences sync with the forum only on `stats.ts-mc.net`. Other hosts keep them in a local cookie because the forum's CORS policy admits only the production origin.

## Two clients

The site is being replaced page by page. Until the redesign goes live the build
has two pages: `index.html` with the current client (`src/client`) and
`next.html` with the redesigned one (`src/next`). The server picks one for each
page load (`src/server/next/shell.ts`):

| Listener | Flag off       | Flag on  | `/staff/*`, `/moderation` |
| -------- | -------------- | -------- | ------------------------- |
| Public   | Current client | Redesign | Current client            |
| Staff    | Redesign       | Redesign | Current client            |

`next.html` is never served as a file, so the public listener can't reach it
while the flag is off. The redesign's own `/api/v1/*` reads answer 404 there
too. If Flags stops answering, the last known value stays in force; a process
that starts without an answer serves the current site.

With the redesign, old addresses redirect to their new ones
(`src/shared/next/redirects.ts`). The redirects are temporary, so turning the
flag off restores the old addresses. A redirect that depends only on a fragment
runs in the client, because servers never see fragments.

`src/next` and `src/web` must not import `src/client`, which is deleted when the
redesign goes live. `src/web` holds what both clients use.

### Working on a redesigned page

Each page owns these files, so pages can be built at the same time:

- `src/next/<page>/` — its components, stylesheet and `sections.ts`
- `src/next/routes/<page>.ts` — its route
- `src/server/next/<page>.ts` — its reads; a new read needs no other server file

A page uses the parts in `src/next/ui` and
`@shepherdjerred/storm-theme/react`. Load data with `useApiQuery` and show it in
a `QueryRegion`, which handles loading, errors and stale data. A `DataPanel`
hides itself without data and can say when counting began. A section is a
fragment (`/adventure#shards`), listed in the page's `sections.ts`; keep the ids
that redirects use. Pass the page's `PageHeader` to `SideNavLayout` as `header`
to put the title beside the side list; a section's `picture` shows in that list.
Replace each `NotBuiltYet` with real data, never with sample
numbers.

Shared charts (lines, columns, heatmaps, money flow, sparkline) are in
`src/next/ui/charts`; give a category the same `color` key on every chart.

#### Data rules for a read

The rules are in `src/server/next/rules/`.

- **2026 onwards**, by Pacific date. Add `WHERE ${sinceStatsStart("occurred_at")}`
  to every query over dated rows; it takes `*_at`, `since`, `day` and
  `pacific_day` columns.
- **Rankings and player lists.** `topPlayers(db, rows, 10)` keeps named people who
  have played since 2026-11-25 Pacific, when the server's own records began. Pass
  every row, best first, with `uuid` and `name`, and no SQL `LIMIT`. When SQL does
  the listing or paging, add `WHERE ${playedSinceRecordsBegan("p.uuid")}`. It looks
  for a session since then: `players.last_seen_at` also moves while a player is
  away. The 2026-01-01 start above is about dated rows; this one is about accounts,
  because balances and lifetime counts have no date.
- **Totals and single records.** `countedPlayers(rows)` is for a server-wide total:
  it includes the unnamed and people who no longer play. `namedPlayers(rows)` is
  for one match's scoreboard or a player's own page, which still opens by link.
- **Cache.** A successful answer is reused for 30 seconds per listener and
  address, with nothing to do. Put `live: true` on a `NextRead` that must not be.

Some values can't be split by year, so label them all-time: `player_vanilla_stats`,
`player_resources` and the vanilla advancement counts in `player_progression`
come from world files that reach back to 2014, and so can
`players.first_seen_at`.

Changes to the frame, `src/next/ui`, `src/next/styles`, `router.ts` and
`src/shared/next/pages.ts` affect every page, so make them in a PR of their own.

Browser tests open the real page HTML with made-up answers:

```tsx
await openSite("/towns", { answers: { "/api/v1/towns": { body: towns } } });
```

Run them with `bun run test:browser`.

## Local Development

```bash
bunx turbo run build typecheck test lint --filter=@shepherdjerred/storm-stats

# Serve the built SPA with deterministic demo data: public on :7420, staff on :7421
bun run build
STORM_STATS_SEED_DEMO=1 STORM_STATS_ADMIN_PORT=7421 FEATURE_FLAGS_MODE=disabled bun src/index.ts

# In another shell, hot-reload the UI on :7423 (API proxied to the staff listener)
bun run dev
# The same for the current client
bun run dev:current
```
