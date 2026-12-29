# The Storm server image

`minecraft-tsmc` runs `docker.io/shepherdjerred/the-storm-server`: pinned,
pre-patched Paper, TheStorm, the MCBridge agent bridge, fourteen supporting
plugins, and repository-owned configuration. The image builds through `docker-bake.json`;
CI publishes immutable artifacts and Delivery records accepted selections in PostgreSQL.
Publish and qualify the candidate, complete any required stopped-volume maintenance,
then request its deployment through Delivery.

The Application declares both the image value and Helm's higher-precedence
`image.tag` parameter from that accepted selection. A release replaces
operational parameter overrides with the declared list; recording credentials
remain supplied by the chart's `extraEnv` secret references.

The Storm uses mc-router's default backend for `ts-mc.net`, `mc.ts-mc.net`,
and status checks that send a resolved IP. The pinned mc-router (1.56.5 through 1.57.1) ignores
`defaultServer` when `externalServerName` is also present, so the Service must
declare only the default annotation. Other servers retain their explicit
hostname routes and take precedence. This keeps the default attached to the
same Service and StatefulSet.
UDP Query remains private to the forum's status service.

## Delivery

`minecraft-tsmc` releases use `retained-volume-restart`. Delivery applies the
exact published image to the existing one-replica StatefulSet and retained
world PVC, then requires owned Argo reconciliation and the selected image
running Ready. A graceful restart can disconnect players briefly. It does not
create a backup or restore a second world.

Scheduled Velero backups are the only backup. There is no verified-restore
mode, preservation controller, or operator restore procedure in this
repository.

The layered Skylands image has an additional pre-start gate. It compares the
shipped `plugins/TheStorm/skylands.json` identity with
`.the-storm-skylands-generation.json` on the data volume before syncing files or
starting Paper. Existing classic Skylands terrain has no such identity and stops
startup until its offline replacement is complete. A genuinely absent dimension
receives the identity without pre-creating its directory. Restarts require the
same world, seed and format. This gate performs no world or BlueMap deletion;
publishing this image does not authorize an automatic reset.

### Skylands transfer

For an initial local authoring copy without a prerequisite deployment, run
`python3 tools/skylands/export-live.py --output <new-private-directory> --confirm-live-export`
from the package directory. It requires no connected players, uses the native
authenticated console to disable saving and flush, streams only the Skylands
save and loading metadata, then restores saving in a `finally` block. An
already-disabled save hold belongs to another operation and is left alone.
The exporter checks the complete file manifest before and after streaming and
verifies extraction locally. A changed save or failed stream is rejected.
This authoring export is distinct from the stopped-save installer below.

`skylands-transfer.json` is an explicit one-shot pre-start maintenance request.
The normal request is `{ "operation": "none" }`. An `export` request with an
`id` and `volumeDigest` copies the complete Skylands dimension and parent loading metadata into
`/data/.storm-maintenance/skylands/<id>/payload`, with a checksum receipt.
Production player data, plugin databases and other dimensions are excluded.
Exports require an initialized native Skylands save and refuse linked paths.
`volumeDigest` is the SHA256 of that volume's `.the-storm-retired-worlds.json`;
requests targeting another volume do nothing, so fresh fixtures are unaffected.
Interrupted exports require inspection and a fresh request ID; the source is
never changed. Run exports only on the intended existing production volume.

Use `python3 /opt/the-storm/skylands-transfer.py --inspect <payload>` to obtain
the reviewed manifest digest. An `install` request contains `id`, `volumeDigest` and `digest`,
and reads that same payload location. It stages and verifies the candidate,
retains the original dimension as `original-dimension` beside the payload, then
installs only `world/dimensions/minecraft/skylands`. Parent save metadata and
production inventories/databases remain in place. Rename interruptions resume
from the durable receipt; completed requests never replay over later live edits.
Rollback requires stopped-volume maintenance using the retained original and
the matching prior release; image rollback alone does not restore terrain.

Installation keeps the existing BlueMap storage. It records changed terrain
region names in `dirty-regions.json` beside the install receipt and refreshes
only those installed region timestamps for BlueMap's normal update scanner.
Unchanged region timestamps remain intact. Removed region names are recorded
too, so an operator can update their former bounds if the old live save grew
beyond the authored copy. Local authoring file permissions are normalized to
the production dimension's directory and data-file modes.

The helper runs before Paper and refuses an actively locked save. A normal
retained-volume deployment does not export or replace terrain unless its image
contains the explicit request. Keep local playtesting in disposable copies and
validate native terrain before approving an installation digest. Transfer data
is private operational staging, never a repository or public PR asset.

### Recover historical title dates

Run from this directory on Linux with the system time zone database installed.
Use a consistent private copy of the server database and the relevant player
files and Paper logs. Keep the manifest outside the world data.

```bash
python3 -m maintenance.title_date_backfill plan --data /scratch/storm-copy \
  --output /scratch/title-dates.json
```

Review the proposed dates, evidence references, and unresolved counts. Paper's
first-played timestamp establishes the Newcomer date for an account with no
recorded reset. Archived logins show presence. Use an explicit first-join or
unlock event or a proven first crossing for other repairs. Run
`python3 -m maintenance.title_date_backfill plan --help` for the optional
reviewed evidence and advancement definitions inputs.
For an advancement threshold proved on the verified first-join day, a
reviewed `first_threshold_day` claim records the timestamp of the evidence
that the player had already reached the threshold that day.

During authorized stopped-volume maintenance, run the same tool against the
offline mount with the reviewed manifest and the SHA-256 printed by `plan`.

```bash
python3 -m maintenance.title_date_backfill apply --data /data \
  --manifest /scratch/title-dates.json --sha256 REVIEWED_SHA256
```

The tool takes the native world save locks and checks the old title values and
account generation before writing. Confirm the changed count matches the
manifest and a replay reports zero changes. To reverse a successful apply, run
`rollback` with the same arguments while the volume is offline. Keep the
manifest private for readback and rollback.

## Plugin and configuration ownership

`owned/plugins/TheStorm/config.yml` registers and enables all 34 Storm modules,
including `creative`, `rwf`, `rwfbots`, and `stats`. The creative world is the recovered
2016 plot map. Keep its Multiverse `auto-load` setting false: Multiverse enables
before TheStorm and cannot obtain its generator then. TheStorm opens existing
legacy or native creative terrain with its plot generator before enabling the
module. Missing terrain, linked files, truncated region files, or two conflicting
terrain stores stop startup; production never creates an empty replacement.
On enable it freezes that world: random ticks are off, so leaves do not decay and
crops do not grow, fire does not spread, vines and snow do not advance, and mob
griefing, TNT, and block-breaking projectiles are off.
Players enter with `/creative`, arriving at the glowstone crossing, and leave
with `/creative leave`; the visit stores their survival body and gives them an
empty creative one. Other modules can request the same entry flow through the
`CreativeEntry` service. Recovered plots are the `plots` list in `creative.yml` (a
blank owner is staff-held); the plugin reads that list and never writes it. A
recovered owner can change that plot. Roads, staff-held plots, and every other
plot stay closed, including a piston, fluid, or explosion that would cross an
edge. A road between plots the same owner merged can be built on, and a
piston, fluid, or explosion may cross that road. `thestorm.creative.bypass`
builds anywhere. Command blocks, structure
blocks, jigsaws, and command minecarts cannot be placed. Players claim an empty
cell with `/creative claim` or `/creative auto` (two new claims; catalog plots
do not count; staff with `thestorm.creative.bypass` or
`thestorm.creative.admin` are exempt). A claim that saves takes the player to
the center of that plot. `/creative home` returns them to a plot they can
already build on. `/creative name`, `/creative desc`, `/creative member`, `/creative trust`,
`/creative deny`, `/creative flag`, `/creative floor`, `/creative wall`, and
`/creative biome` persist in the claim store. `/creative flag
<name> on` or `off` sets `pvp`, `use`, `vehicle`, `mob-interact`, or `explosion`
for visitors. They default off. Break and place follow the role. A flag does
not change a world gamerule. A floor, wall, or biome choice is stored on the
claim and does not rewrite the plot. Grass, stone, and plains stay the generator
defaults. `/creative clear confirm` restores that plot's footprint, including
its wall, to the generator plus those choices, and does not change the road.
`/creative reset` restores flags and those choices without changing blocks,
members, the name, or the description. `/creative unclaim` deletes a plot the
player claimed themselves once the footprint matches the generator again and
the plot is not merged. Recovered plots stay on `/creative admin unclaim <id>`.
`/creative merge <id>` links the owned plot the player is standing on with
another plot they own that shares a side. The road stays. `/creative unlink`
separates them once that road matches the template and copies members, the
deny list, and flags onto each plot. `/creative save <name>`, `/creative load`,
and `/creative paste <name>` keep a personal schematic of the one plot the
player is standing on, under `creative-schematics/<uuid>/<name>.schem`. Paste
refuses a footprint that is not the generator, a schematic that is not one
plot, and a command block, structure block, jigsaw, or command minecart.
`/creative download` remains the staff-fetchable `x_z.schem`. `/creative rate
<1-5>` stores one score per player. `/creative comment <text>` adds a public
comment, capped by `commentLength` (140) and `commentCap` (20) in
`creative.yml`. The owner deletes the latest comment. Anyone else deletes
their own latest comment. `/creative info` shows the average and the latest
three comments on a claimed plot. A member or trusted player
can build. A trusted player can add or remove members. A denied player cannot
enter that plot or be teleported into it. `/creative tp <id>` visits a plot
the player is not denied on. `/creative home` still returns to a plot they can
build on. The plugin never writes `creative.yml`. `/creative download`
saves one `x_z.schem` under the plugin data folder `creative-schematics` for
someone to fetch outside the world; it is not mailed. `/creative admin assign`,
`unclaim <id>`, `clear confirm <id>`, `move <from> <to>`, and `scan` require
`thestorm.creative.admin`. The console can run unclaim, clear, and move. Assign
and scan still need a player. Unclaim releases that plot and redraws its map
marker without changing blocks. Clear writes the empty spawn footprint first,
leaving the road, then releases it. Move copies one unmerged plot onto an empty
cell, then leaves that same footprint behind. A merged plot is refused. Scan
reports claim drift and does not rewrite the catalog. BlueMap draws a Plots marker set on
the creative world's maps only. Clicking a plot outline shows its name, or the
owner's username when it has no name; names are not continuously drawn on the
map. The player-facing map is the map named creative on
`https://livemap.ts-mc.net/`, beside survival. GrimAC's owned config has no
per-world exemption key, so the module pauses flight and creative-break checks
through Grim's API only while the player's world is creative, then restores the
checks it paused. The module
also refuses to start unless CoreProtect is
recording block, sign, bucket, entity, and WorldEdit changes for that world. The rwf map world is provisioned on live. RWF creates
or loads its explicitly declared owned void lobby before starting gameplay;
it preserves the lobby's identity and saved terrain across restarts.
Storm owns gameplay, economy, chat, towns and locks, quests, NPCs, skills,
arena, moderation, Discord relay, sleep, graves, and native world borders.

Players from Mechanic II can build the classic small obsidian frame or the
seven-block-wide, one-block-thick circle, with a wall sign and button on
opposite sides. Put the gate name on line one and the network name on line
three; an unknown name creates a public network, and a blank name uses `central`.
Private and town networks are created with `/stargate network create`; private
network owners manage invitations with `/stargate network invite` and `uninvite`.
Right-click the sign to select another gate, press the button and enter. To fix
the destination, put its name on line two; add `A` on line four to keep that
gate open when its destination and permissions allow. Mechanic II, III, IV and V
may own 1, 2, 4 and 6 gates across all networks (`limits` in `stargates.yml`), of
which at most four may be always open. Gates already over a limit stay and keep
working; their owner cannot add another until they are below it. The gate owner can
break a gate's frame, sign or button to unregister it, or use `/stargate remove
<network> <gate>`. The rendered signs use the original `-Name-`, `>Destination<`
and `(Network)` layout. Gate definitions and stable owners persist in sign
metadata in the world; the database indexes them and stores private invitations.

Gate travel is free and checks network access, town protection and the shared
teleport safety rules. A single rider can bring a boat, minecart, horse, pig or
strider when there is enough safe, permitted landing space. Dismount before
entering Creative. Server-owned world gates use the seven-block-wide
obsidian circle, declared in `stargates.yml` with the origin at the middle of
the bottom row. The sign and button attach to opposite sides, two blocks above
the origin. Each gate must explicitly declare `allowPreservedPortal`; leave it
false unless its exact portal interior has been approved for temporary changes
on preserved land. Even when true, only the configured interior is filled and
cleared; preserved signs are not rewritten. Each
destination needs an explicit landing in its world. Creative's configured landing
must match its entry point, and travel uses the inventory-isolated creative entry
service. The server evaluates the managed
`the-storm-stargates-enabled` flag at startup and fails closed if it cannot
evaluate it. A flag or gate config change requires a restart. The World Gate in
the east court off Welcome Plaza has an approved interior exception in Spawn.
When moving a server gate, place the new frame and controls before releasing its
coordinates. Test travel at the new site before removing the old frame. Keep
the before-edit snapshots and previous release available for rollback.
Until the gate registry loads, the plugin cannot distinguish stored gates from
ordinary blocks. It therefore blocks sign edits, edits to obsidian, portal blocks,
signs and buttons, and portal travel across all worlds. If loading fails, the
server logs the failure and those protections remain until a successful restart;
repair the storage issue before restarting.

The supporting plugins are LuckPerms, WorldEdit, CoreProtect, BlueMap, Chunky,
Geyser-Spigot, floodgate, BedrockSkinFixer, Multiverse-Core, ViaVersion,
ViaBackwards, Citizens, GrimAC, and Simple Voice Chat (`voicechat`). `plugins.json` is the authority for their versions, artifact URLs,
and hashes. CoreProtect 25.1 is unpublished, so the image downloads it from
`https://public.sjer.red/the-storm/plugins/CoreProtect-25.1.jar`. That object
sits outside `pr/assets/` and the public bucket keeps it. Compile stays on the
public 24.1 API. Multiverse loads resource worlds before TheStorm; the world module
validates those worlds and does not generate them during startup.

Players see the map as **LiveMap**. `build-livemap.sh` extracts BlueMap's WebGL
engine and translations from the checksum-verified BlueMap jar, replaces only
the upstream Vue `#app` mount with a bootstrap that dispatches
`storm:livemap-engine-ready` before loading the map and
`storm:livemap-engine-loaded` afterward. It merges the content-hashed
`livemap-engine-*.js` asset with The Storm's first-party UI built from
`packages/storm-livemap` (`_storm-livemap-ui` Bake target). The owned icon and
social image in `server/livemap/` match the player docs. It preserves the plugin
artifact, `window.bluemap`/`window.BlueMap` JavaScript API, and upstream credits.
Changed assets and translations use content hashes in their URLs so cached
default branding cannot leak through.
On each boot, the entrypoint copies the bundled static files into
`/data/livemap/web`. BlueMap owns settings, maps, and live data in that
directory. Non-root installs use the runtime UID and volume group, including
root-owned PVC mounts.
Existing directories owned by another UID retain their ownership and permissions
when the runtime user has write and search access. This includes the separate
render volume root provisioned with Kubernetes `fsGroup` permissions.
Archived world viewers are independently published and do not use this bundle.

BlueMap renders with two low-priority worker threads. This bounds background
map parallelism within the server's three-CPU request while leaving the main
server thread at its normal priority. Monitor tick rate and container memory
during bulk generation and rendering.

LiveMap's generated files use the separate `minecraft-tsmc-livemap` claim at
`/data/livemap`. Backups leave it out, because LiveMap can render it again from
the worlds. Scheduled Velero backups cover the world claim. An empty claim
needs no preparation: the entrypoint installs the web app, and LiveMap creates
its other files and renders every configured map again.
The webserver and file storage settings resolve the webapp path from the
active image.

`MCBridge.jar` is built from `plugin/bridge` alongside TheStorm.jar. It serves
the mc-harness agent API on port 25580, which has no Service or ingress and is
reached only through `kubectl port-forward`. It requires `MC_BRIDGE_TOKEN`
(the `storm-brain` 1Password item) and disables itself without one.

Citizens provides the player bodies for story NPCs (`npcs`) and Red Warfare bot
combatants (`rwfbots`). TheStorm declares it, CoreProtect and WorldEdit as
required `load: BEFORE` dependencies, so TheStorm does not start without them. Nobody is granted `citizens.*`
permissions; the plugin has no owned LuckPerms configuration and `/npc` stays
operator-only. See [Citizens artifact](#citizens-artifact) for how its jar and
runtime libraries are sourced.

Legacy gameplay jars are retired, including manually installed ones.
The image removes stale top-level jars with `REMOVE_OLD_MODS`; no hand-placed
jar is exempt. Their old data is archived during the one-time cutover.

Configuration belongs in these places:

| Location                                                   | Ownership                                                                             |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `owned/plugins/TheStorm/*.yml`                             | Strict, typed gameplay configuration                                                  |
| `owned/plugins/TheStorm/{npcs,quests,shops,arena/arenas}/` | Content trees mirrored exactly on every boot                                          |
| `owned/plugins/TheStorm/snd/nav-manifest.json`             | Names each baked rwf navigation mesh by sha256; the image build downloads them        |
| `owned/plugins/Geyser-Spigot/config.yml`                   | Floodgate authentication, NetherNet, and Bedrock ports                                |
| `owned/plugins/BlueMap/core.conf`                          | Map bootstrap configuration                                                           |
| `owned/plugins/Citizens/config.yml`                        | NPC tab-list, player-list, and nameplate hologram defaults, overwritten on every boot |
| `owned/plugins/GrimAC/`                                    | Pinned upstream config and evidence-only punishment commands                          |
| `owned/plugins/voicechat/voicechat-server.properties`      | Optional Simple Voice Chat UDP 24454, `mc.ts-mc.net`, and zero-recording policy       |
| `world-protection/`                                        | Per-dimension anti-xray profiles applied before Paper boots                           |
| `patches/`                                                 | Selected Bukkit, Paper, Spigot, and Chunky settings forced on every boot              |
| Homelab chart                                              | Server identity, credentials, and service bootstrap                                   |
| Persistent volume                                          | Worlds, vanilla inventories, permissions, plugin databases, and runtime state         |

The Search and Destroy bots' `nav.sndnav` meshes are not in Git and never enter the image from
the build context (`Dockerfile.dockerignore`). The `fetch` stage runs
`fetch.sh nav` over `nav-manifest.json`, downloading each mesh by sha256 with
the same verified download as the jars, and the release stage copies them
beside each map's files. The `smoke` stage checks every mesh's bytes and that
the lobby and each map folder has one. The package README's Navigation meshes
section covers baking and publishing.

### Illustrated menu pack

Run `bun run pack:publish` in `packages/the-storm` whenever the Canvas pin
or pack assets change. The `:settings:stormMenuPack` Gradle task builds
`storm-menu.zip` and `storm-menu.json` under
`plugin/modules/settings/build/storm-pack/`. The plugin embeds the JSON
manifest. The publisher checks the ZIP against both hashes, uploads a
missing object to the public asset bucket under its SHA-256 and reads the
public URL back. Existing objects are immutable so an older plugin can
still request its own pack after rollback.

Run `bun run pack:verify` for a read-only check. The server image build also
checks that the public ZIP matches its plugin. A Java player can decline the
download and use plain menus. The server never fetches the pack at boot.

The patches keep survival mechanics vanilla where Spigot and Paper defaults
diverge. Hunger and thunder use vanilla values. Entity activation throttling is
off, so far-away farm mobs tick normally. Full hoppers have no extra cooldown,
entity collisions are uncapped, players take cramming damage, phantoms attack
anyone, and pearls in unloaded chunks keep their thrower, so stasis chambers
work. Every Paper `unsupported-settings` exploit stays explicitly off: no TNT,
carpet, rail or sand duplication, no headless pistons, and no breaking of
bedrock or end portal frames. The mob caps above vanilla, the 15-minute item
despawn, and levelled mobs remain deliberate Storm changes. Patches overwrite
volume files on every boot, so removing an op leaves its last value in place;
restore a default by putting its value explicitly.

Never add `plugins/TheStorm` itself to `owned.roots`: it contains the runtime
database. Floodgate generates its private key on the volume; the image never
owns or copies that key. `plugins/Citizens` is not an owned root either: it
holds Citizens' downloaded `lib/` cache and `saves.yml`, which persists the
story NPC bodies and which Citizens writes hourly and on shutdown. Bot NPCs
never enter that file because `rwfbots` keeps them in an in-memory registry.

## Startup contract

The multiplayer-list icon is `assets/server-icon.png`, rendered at 64×64 from
the original cloud-backed TS in `../../storm-theme/assets/brand/mark.svg`. Run `bun run icon:render`
from the package after editing the source, then `bun run icon:check`.
The image installs it as `/data/server-icon.png` on every boot, replacing any
stale volume copy. `boot-check.sh` verifies its bytes on each boot.

The entrypoint processes each `remove.list` file once and records it in
`/data/.the-storm-removed`. Recreated runtime files survive later boots.
Content-only roots are mirrored with checksum comparison and deletion of
obsolete content. itzg synchronizes the baked jars and files, applies patches,
and starts the pre-patched Paper without downloading it.

Only the bot personality directory is mirrored as an owned root. The sibling
`rwfbots/learning` directory contains retained models and diagnostic artifacts
and must survive server restarts.

The stopped-volume `maintenance.snd_world_transition` utility stages verified
copies of the existing Search and Destroy dimensions, player data, and parent
and Multiverse metadata under `.storm-maintenance/snd-world-transition/<request>`.
Its `stage.json` receipt inventories exact legacy world-ID strings in the
copied player NBT; it does not identify every world reference or activate a
world. Recognized historical backup files are copied but marked unparsed, and
an absent player-data directory or any unparsed file makes the inventory
incomplete. Keep the receipt and player-data copy private. Player and plugin
references and Paper/Multiverse restart behavior must be resolved before any
transition can be applied.

For review on the same stopped copy, run
`python -m maintenance.snd_world_transition --data <stopped-volume> --request <id> --generate-candidates`.
This writes separate player-data candidates for known dimension fields and
rejects old world IDs at unknown NBT paths. It leaves originals unchanged and
marks unparsed backups as incomplete coverage; it does not update the registry,
plugins or live worlds.

`python -m maintenance.snd_data_transition --data <stopped-volume> --request
<id>` stages hash-verified copies of legacy recordings and bot learning data
under `.storm-maintenance/snd-data-transition/<id>`. Stop every writer,
including the Temporal archive worker, before running it; world locks alone do
not establish that the archive worker is stopped. The private `stage.json`
records source hashes and missing directories; `COPYING` means an interrupted
or failed staging operation, and that request cannot be reused. The command
rejects existing active destination paths and never activates staged data.
Archive markers are copied unchanged and still reference their original object
keys. Activation requires a coordinated Temporal workflow and schedule
transition, draining or replaying outstanding work, and verifying copied
object-store data by reading it back and hashing it before changing receipts.
Preserve the recording identity HMAC salt and payout idempotency keys.

Anti-xray defaults to mode 3 with air and all Overworld ore heights covered.
The Nether profile includes ancient debris. Authored arena dimensions and the End
disable obfuscation. Existing per-world settings outside the owned anticheat section
are preserved. LiveMap configuration is unchanged and can expose underground areas.

Profiles apply to native initialized dimensions. Paper 26.3 rejects config-only
dimension directories, so the entrypoint never creates them. On a new volume,
provision the worlds and restart before opening authored arenas; the first
generation uses global defaults. Existing native dimensions receive their profile
before Paper starts. An existing dimension without native world-gen settings fails closed.

Grim findings are retained by Safety even while correction rollout is off. The
supported 26.3 artifact is a pinned build; acceptance must cover legitimate
arena abilities and actual cheat cases before enabling corrections. Floodgate
players are exempt in Grim, so its detection covers Java clients.

CoreProtect and Spigot raw chat/command logging are disabled in favor of Safety's
redacted text journal. CoreProtect block, sign, item, entity and session tracking
remain enabled. The game SQLite database uses full synchronous WAL commits.
Safety evidence has no automatic purge path.

Required external credentials are supplied through the existing 1Password
grants: Storm Discord token/channel, brain bearer token, RCON credentials, and
the CoreProtect donation key.
The active agent uses the homelab brain service. Unlocked chest theft and
permitted PvP are allowed; ban and temporary-ban recommendations escalate to
human staff. Filed, escalated, reopened and triaged tickets reach the owner
named by `owner.discordUserId` in `plugins/TheStorm/discord.yml` as a
notifying Discord DM carrying the full report. That DM does not depend on host
presence or its hours. Ticket events never post to the relay channel. Merchant visits additionally require their production
managed flag.

Essentials asynchronously loads the existing windmill spawn chunk and holds
logins closed until its floor and clearance are safe. Arena and shard startup
checks validate their existing chunks, containers, and altar. A startup log
listing all modules alone does not prove these asynchronous checks succeeded.

## World layout

Converted chunks can lack native light data. The owned BlueMap maps
(`plugins/BlueMap/maps/world.conf` and `map2.conf`) set
`ignore-missing-light-data: true` and `ambient-light: 1`, so those chunks stay
readable. See the
[BlueMap map configuration](https://bluemap.bluecolored.de/wiki/configs/Maps.html).

The Bukkit world spawn remains at `(0,65,0)`; seasonal door offsets use it.
Storm's player spawn is the existing windmill entrance at `(68.5,69,66.5)`.
Borders are declared in `owned/plugins/TheStorm/world.yml`. `world` and `map2`
have circular borders of radius 7000 and 12000.

## Crystal conversion

Hold automatic selection for `minecraft/tsmc` before merging the cutover.
Allow `minecraft/sandbox` to qualify the exact candidate. Verify Delivery's
declared production configuration includes the maintenance startup probe,
then start a deployment of that exact qualified version set with the current
production generation. This applies the probe in the same restart as the
candidate. Resolve pending crystal payments and active shop recoveries while
the current server can still settle them.

The candidate pauses before starting Paper if its bundled request matches the
existing save's world identity and the conversion receipt is absent. The
normal retained-volume restart provides the stopped mount in the new pod.
Check the pod's image digest against Delivery and wait for the conversion
message before running maintenance inside that pod. Keep the plan and SQLite
preimage in the pod's separate `/backups` mount while preparing them, then copy
both to restricted, independent operator storage and verify the copied hashes
before applying.

```bash
cd /opt/the-storm
python3 -m maintenance.economy_rebalance --data /data --candidate /plugins/TheStorm.jar --image "$CANDIDATE_IMAGE" --plan /backups/crystals.json
python3 -m maintenance.economy_rebalance --data /data --candidate /plugins/TheStorm.jar --image "$CANDIDATE_IMAGE" --plan /backups/crystals.json --preserve
```

Review the old and new totals and verify the exported copies. Apply the same
plan with `--apply` in place of `--preserve`. The command locks the stopped
world and checks the source database, candidate jar, and exact image
reference. The transaction adjusts wallets through the ledger, converts
indexed listings, board rewards and unpaid seasonal cash, and commits the
receipt. Paper starts when it observes that receipt. If the apply response
was interrupted, check for the matching receipt before retrying. Repeat the
exact apply command only while Paper is still stopped. Shops use the receipt
to reconcile visible prices, and skills use it to settle gifts earned before
conversion.

Keep market rental admission closed until wallet, shop price and claim checks
pass. The preimage supports rollback before the candidate starts. After the
candidate writes world prices, repair forward or recover the database and
world together through the authorized backup procedure. Restore automatic
selection after the exact deployment passes live checks.

## Rollback

An image rollback is the same retained-volume restart: the previous image
starts against the existing world PVC. Scheduled Velero backups remain the
backup. Do not combine an old plugin database with newer player data.

## Citizens artifact

Citizens publishes only mutable Maven snapshots; the runnable plugin jar exists
only on Jenkins,
`https://ci.citizensnpcs.co/job/Citizens2/<build>/artifact/dist/target/`.
`plugins.json` pins build 4269 (`2.0.44-b4269`, 2026-11-01) by URL and sha256,
as does `tests/e2e/harness/pins.ts`. The plugin compiles against the same
Jenkins jar: `plugin/gradle/libs.versions.toml` pins `citizens` to that build,
`settings.gradle.kts` resolves it through an ivy repository, and
`verification-metadata.xml` checksums it. Jenkins prunes old builds and exposes
no JSON API, so when the URL stops resolving the pin must be re-fetched from a
newer build: download the jar, record its sha256, boot it once against the
pinned Paper build, and update `plugins.json`, `pins.ts` and the catalog pin
with its verification metadata together.

At boot Citizens downloads its own runtime libraries from Maven Central into
`plugins/Citizens/lib/`: Adventure 4.26.1 and its serializers relocated to
`clib.net.kyori`, jspecify, scoreboard-library, phtree, joml, fastutil and
mocha. The relocation step runs inside Citizens with a relocator it also
downloads, so the image cannot pre-bake those jars the way it pre-patches
Paper without re-implementing Citizens' loader. The first boot on a volume
therefore needs egress to `repo1.maven.org`; later boots reuse the cached
`lib/` because the directory is not an owned root. A boot without egress and
without a warmed `lib/` fails Citizens' enable, and TheStorm, which requires
Citizens, does not start.

The Jenkins URL is a single point of failure for image rebuilds. If it is
pruned before a newer build is accepted, the jar should be mirrored the way
`packages/macos-cross-compiler` mirrors its SDK tarballs: a private SeaweedFS
bucket declared in `packages/homelab-cdktn/src/stacks/seaweedfs.ts` (for
example `the-storm-artifacts`, `prevent_destroy`), the object uploaded once
with the existing S3 client in `packages/toolkit` (`toolkit pr asset` writes
under `pr/assets/`, which expires after 365 days; a retained jar uses a stable
key, the way CoreProtect does), and
`plugins.json`/`pins.ts` repointed at the bucket URL with the same sha256 so
`fetch.sh` keeps verifying the bytes. Nothing has been uploaded yet; the pin
stays on Jenkins until that mirror exists.

## Historic land protection

`owned/plugins/TheStorm/heritage.yml` is the mandatory preservation catalog.
It protects Spawn, reconstructed historical towns and dwellings, and the Colosseum
across the full world height. Settlement and Rustworks are protected in their
separate arena worlds. Wilderness remains editable.
Original Towny claim files were not recovered; the displayed boundaries are
reconstructed preservation footprints. Claim flags, unclaiming and town
deletion cannot remove this protection.

The catalog's `archives` list binds each restored world to the SHA-256 of its
approved source archive and to that world's SERVER spawn site. Restoration
tools select the sites of one archive's world. Sites in worlds without an
archive, such as Settlement and Rustworks, preserve modern builds. Every
catalog world must be loaded before TheStorm enables towns.

Verified editors may intentionally edit only the catalog's proven construction
chunks. Buffers remain in staff custody. Exact shop boundaries and their assigned
owner UUIDs live in `parcels.yml`; provenance distinguishes direct evidence from
reasonable sign/name matches. Permanent historical shops have no rent or
expiry. Public container permissions do not inherit into historical holdings.

The offline restoration imports built-in container locks throughout these
holdings, including furnaces, brewing stands and hoppers. Assigned shop owners
manage their shop's locks; joint owners can open, unlock and manage trust. Town
construction chunks use their identified leadership, with ordinary member
sharing and redstone access initially disabled. Unidentified holdings and
ownership boundaries remain in staff custody. Historical locks retain archived
owner names before those players rejoin, do not consume the ordinary lock quota,
and keep their ownership when a player leaves a town. Hopper transfers require
the same primary owner at every locked endpoint.

The immutable floor blocks destructive environmental changes. Sheep may graze
grass blocks, grass blocks may regrow, and existing crops may age and farmland
moisture may change. Farmland trampling, decorative grass removal, leaf decay,
fire, explosions, mob block changes and cross-boundary mechanisms are denied.
`/town list [page]` and `/town info <name>` expose the shared public directory,
including staff-held sites with their actual member and claim counts.

The catalog does not restore terrain or historical town membership. On startup,
the towns module imports each site's declared stable town identity. PLAYER sites
receive their evidenced owner. Other named town candidates are created in
historical staff custody, with no player mayor or members. Their directory entry
states that the mayor is unassigned and invites returning players to open a
`/ticket`. Staff assign an evidenced mayor with `/town admin assign`, which
keeps the town's identity. Existing towns and
memberships are never replaced. Conflicts are logged for staff review and retried
at the next startup. Durable import receipts prevent a previously imported town
from being recreated after it is disbanded. The import does not create claims or
infer residents; terrain and locks require separate restoration operations.

For the five identified town owners whose saved beds are outside their town,
`/home town` travels to a surveyed point in the preserved town using
the ordinary home teleport's pricing, protection and safe-landing checks. It is
a travel destination, not a restored bed or a reconstructed claim.

## Local checks

Real-Paper acceptance uses the local `plugin/dist/build/libs/TheStorm.jar`.
Set `STORM_E2E_PLUGIN_JAR` to an existing immutable jar when reproducing behavior
against a published baseline; the harness still creates a disposable server and
runs the same assertions. This does not select or change the production image.

```bash
bun run --cwd packages/the-storm build
bun run --cwd packages/the-storm test
bun run --cwd packages/the-storm test:e2e
bun run --cwd packages/the-storm test:full
docker buildx bake --load the-storm-server
docker buildx bake --set the-storm-server.target=smoke the-storm-server
packages/the-storm/server/boot-check.sh the-storm-server:dev
```

The full-module suite uses a separate `TheStormFixtures.jar` to prepare
synthetic worlds and blocks at the shipped coordinates. It is never shipped
in TheStorm.jar or the production image. The fake brain and Flags boundary
exercise gameplay without external AI calls. A deliberately malformed Discord
token tests module wiring without posting externally; it cannot prove real
Discord authentication.

The boot check uses that fixture jar with the chart's security settings:
uid 1000, gid 3000, supplemental group 2000, read-only root, and no capabilities.
Fresh and legacy-config volumes each boot twice, including offline restarts.
The checks cover jar cleanup, runtime database preservation, content delivery,
patch application, all modules, and first-boot Geyser/Floodgate setup.

Java connections reach the server through mc-router; the server runs at one replica around the clock and restarts briefly for updates only when no players are online.
Bedrock players enter `mc.ts-mc.net` and leave the port at 19132. Servers
saved on port 30004 still connect. In the pod, UDP 19132 is RakNet and TCP
19132 is NetherNet signaling. Service `minecraft-tsmc-bedrock` publishes both
on NodePort 30004. NetherNet
gameplay is UDP 19133, published as NodePort 30005. The router forwards
public TCP and UDP 19132 and 30004 to NodePort 30004, and public UDP 19133 to
NodePort 30005. There is no public UDP 30005 forward.
Chat signing: Bedrock players have no Mojang chat-signing key, so the
image sets `ENFORCE_SECURE_PROFILE=FALSE` (itzg writes
`enforce-secure-profile=false` into `server.properties` on every boot).
With Paper's default `true`, Floodgate players join but cannot chat
("missing profile public key"). Java players with a key still sign
their messages; TheStorm's channel renderer re-renders each line, so
Java clients show those lines as unsigned/modified rather than
Mojang-verified — normal for custom chat, and moderation is TheStorm's
own Safety pipeline, not Mojang chat reporting.

Bedrock skins reach Java players through the GeyserMC Global API:
Floodgate applies the converted skin, and BedrockSkinFixer re-fetches it
from `https://api.geysermc.org/v2/skin/<xuid>` shortly after join (with
retries, and again on an operator's `/skinfix [player]`) and applies it
through Paper's profile API, so a Bedrock player whose skin Floodgate
left as the default Steve/Alex is seen with their own skin on Java.
Players linked to a Java account keep their Java skin. The fetch is
HTTPS on port 443, which the namespace egress policy already allows to
public addresses. Character Creator parts beyond the standard 64×64
skin cannot be represented on Java and are dropped by the converter.

Geyser advertises gameplay as `ipv4.ddns.sjer.red:19133` so clients are not
offered the IPv6 addresses on `mc.ts-mc.net`. This direct route requires
the server to be online first. Java on `ts-mc.net` uses an SRV record for TCP
25565 and needs no typed port. That public port reaches mc-router NodePort 30000. There is no public TCP 30000 forward.

Optional Java proximity and group voice chat runs through Simple Voice Chat
(`voicechat`) on UDP 24454, published as NodePort 30006 (`externalTrafficPolicy:
Local`) and forwarded by the router from public UDP 24454. `voicechat-server.properties`
sets `voice_host=mc.ts-mc.net` (the unproxied IPv4-only CNAME to
`ipv4.ddns.sjer.red`), `force_voice_chat=false`, `enable_groups=true`, and
`allow_recording=false`. Vanilla Java and Bedrock clients do not need the mod to join.
