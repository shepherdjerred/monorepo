# The Storm

The Paper plugin behind [The Storm](https://ts-mc.net), a community and economy
Minecraft server (originally 2014–2017, revived on the homelab's
`minecraft-tsmc`). All gameplay code lives in one plugin, `TheStorm.jar`, built
from `plugin/`.

The [player changelog archive](changelogs/README.md) collects weekly forum
posts, screenshots, Discord updates and ad copy.

The [promotion manifest](promotion/manifest.md) tracks existing advertising
placements, account references, reusable copy and images, and the manual
daily/weekly maintenance cadence.

## Layout

| Path                               | What it is                                                                                                             |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `plugin/`                          | Gradle build (Java 25, Paper API 26.3)                                                                                 |
| `plugin/core/`                     | Shared runtime: module contract, strict config parsing, `Result`, SQLite storage, the scheduler port, house text style |
| `plugin/modules/<name>/`           | One project per gameplay module (economy, towns, quests, ...)                                                          |
| `plugin/dist/`                     | Assembles the shaded `TheStorm.jar` and the plugin entry point                                                         |
| `plugin/architecture/`             | ArchUnit rules that enforce the layering below                                                                         |
| `plugin/tools/rwfmap/`             | Offline rwf map analysis: bakes and verifies the bots' `nav.sndnav` artifacts (not shaded into the plugin)             |
| `plugin/build-logic/`              | Convention plugins: compiler strictness, formatting, PMD, tests, jOOQ codegen                                          |
| `plugin/bridge/`                   | `MCBridge.jar`, the agent bridge HTTP API (WorldEdit, region reads, snapshots, events); never part of `TheStorm.jar`   |
| `plugin/gradle/libs.versions.toml` | Every dependency and plugin version                                                                                    |
| `playtests/`                       | mc-harness scenarios (Citizens actors on the `storm-dev` sandbox); run with `toolkit mc playtest run playtests/`       |
| `server/`                          | The `minecraft-tsmc` server image: pinned jars, config bundle and patches (see `server/README.md`)                     |

## Commands

Gradle comes from mise (`.mise.toml`); there is no wrapper.

```bash
bunx turbo run build typecheck test lint --filter=@shepherdjerred/the-storm
cd packages/the-storm/plugin
mise exec -- gradle check                  # everything, including PMD and JaCoCo
mise exec -- gradle spotlessApply          # format
mise exec -- gradle :dist:runServer        # local Paper 26.3 with the plugin
mise exec -- gradle fetchRwfNavs           # fetch the baked nav.sndnav files nav-manifest.json names
mise exec -- gradle bakeRwfMaps            # (re)bake snd/maps/*/nav.sndnav for the bots
mise exec -- gradle verifyRwfMaps          # fail if a shipped nav.sndnav is stale (part of check)
mise exec -- gradle resolveAndLockAll --write-locks   # after changing dependencies
mise exec -- gradle --write-verification-metadata sha256 build
```

The jar is `plugin/dist/build/libs/TheStorm.jar`.

For a focused edit, name the Gradle project and test class directly. For
example, from `plugin/`, run
`mise exec -- gradle :shards:test --tests '*ShardsConfigTest'` after changing
the shipped shards configuration. To verify the entire plugin or client
chain independently, use `bunx turbo run lint:plugin --filter=@shepherdjerred/the-storm`
or `bunx turbo run lint:client --filter=@shepherdjerred/the-storm` from the repo root.

The plugin and client use Gradle's local build cache. Both load
`plugin/gradle/build-cache.settings.gradle.kts` so a plugin edit can reuse
unchanged client tasks. For the scoped Turbo commands above, the toolkit
wrapper brokers `GRADLE_BUILD_CACHE_READER` for read-only access to the
homelab cache. In CI, `GRADLE_BUILD_CACHE_URL` enables the shared
`ci-cache` service. It requires `GRADLE_BUILD_CACHE_USERNAME` and exactly one
of the read or write passwords. Only the writer can publish entries. See
[CI pipeline shape](https://wiki.sjer.red/explanation/ci-pipeline-shape/) for
the trust boundary.

## Player-facing copy

`core` and each plugin module keep their Minecraft and Discord messages in
`plugin/core/src/main/resources/copy/core.yml` and
`plugin/modules/<module>/src/main/resources/copy/<module>.yml`.
`GenerateCopy` turns the YAML keys into typed `domain.<Module>Copy` (and
`core.domain.CoreCopy`) methods at build time. Use `core.text.MiniCopy` for
messages that contain MiniMessage formatting, and pass values through the
generated methods rather than keeping visible text in Java.

`CopyCatalogTest` enforces these guardrails across `core` and every module:
every catalog key must be referenced in its project, and inline player-facing
string literals are rejected in direct sends (`sendMessage`, `sendActionBar`,
`HouseStyle.{info,success,error}`), `createInventory` titles, Brigadier
`LiteralMessage` tooltips, Discord DMs (`notifyPlayer`, `dmNotify`), `PerkMeta`
display names/descriptions, and non-logger `Component.text` English prose.

Run `bun run --cwd packages/the-storm copy:export` from the repository root to
review all plugin copy catalogs (`core.yml` and every module catalog) in one
output. Add `-- --summary` for a file and line count, or `-- --include-content`
to include server-owned YAML copy.

## Content admission and evidence

The `safety` module runs before chat. Its shared `core.safety.ContentSafety`
port screens publications and records attempts, window verdicts,
scores, final decisions and publication receipts in the permanent
`safety_submission` and `safety_event` tables. The shared moderation contract
comes from `../storm-brain/contracts/content-moderation.json`; the evidence
query contract comes from `../mc-harness/src/protocol/evidence-contract.json`.
Both Java and TypeScript validate their wire fields against these files.

When `the-storm-async-chat-moderation-enabled` is on (default), native `AsyncChatEvent`
chat and live chat/whisper commands (`/g`, `/war`, `/tc`, `/sc`, `/t`, `/me`, `/msg`,
`/w`, `/r`) use two-stage moderation: Stage 1 synchronously blocks credential leaks,
egregious slurs/threats/CSAM, repeated-link spam, and burst floods in under 1 ms while
delivering ordinary speech and mild profanity with 0 ms hold and native chat signatures
intact; Stage 2 screens delivered lines asynchronously through `storm-brain`. Only a
`block` verdict retroactively deletes signed Java messages (`Server.deleteMessage`),
retracts relayed `#server` Discord messages, notifies the sender with an appeal hint, and
applies strikes/mutes; a `review` verdict leaves the line delivered, keeps the evidence
and queues it for staff without telling or penalizing the author. Profanity, banter,
venting and quotes are allowed; only clearly hostile content is blocked. In production
the content-safety flag keeps its last answer (or its on default) during a Flags outage,
and each flag evaluation retries once after a short jittered delay. Flag-provider
failures and Stage-2 outcomes are `GameMetrics` counters exported on `/metrics`
(`thestorm_flags_evaluation_failures_total`, `thestorm_safety_stage_two_total`).
Persistent and world-visible surfaces — proposed signs and books, anvil and creative item
names, name tags, nicknames, town names, mail/letters, tickets, other unknown-argument
commands, and Discord ingress — remain pre-gated before publication. Commands containing
only known identifiers are audited directly. An approved command runs as its sender, and a
command that is unknown, not permitted or malformed gets the same error a typed command
would. Authentication commands and credential-shaped strings are redacted before storage.
Allowed and rejected text, including DMs, stays in the private archive indefinitely.
Loaded saved signs, containers and entity names are snapshots with unknown creators;
their observers receive no offense attribution. Visual map art is not text screening.

CoreProtect owns block and item history and rollback. Safety adds denied interactions,
inventory metadata, text, and Grim findings with gameplay context. The console also
records each player command (authentication arguments redacted), a position sample
every minute, and each teleport, so a session can be read from Loki without opening
the evidence archive. Activity snapshots
retain their original payloads and timestamps in batches of up to 128, with one
activity database job in flight so bursts do not fill the shared writer queue.
Shutdown queues any remaining snapshots before the database closes. Safety requires the
checksum-pinned Grim runtime; development profiles with Safety off can run without it.
Its movement and packet corrections have an
independent managed rollout gate; no automatic ban commands are configured.

Chat filters accept up to 2,000 Unicode code points. Paper's command transport allows
4,096 characters, including the command and recipient; vanilla chat UI remains 256.
Length is a transport/filter limit and never a misconduct strike.

Focused real-Paper acceptance includes `tests/e2e/safety.e2e.test.ts` outside CI.
The evidence tests cover pagination, private exports, interruption recovery and a
stopped-database restore. Operator review uses the existing agent queue plus private
`toolkit mc evidence` queries; see the wiki's safety review procedure.

## Contributor verification

Minecraft CI runs unit tests on pull requests. One light Paper smoke runs
nightly on main as the second workflow of the extended pipeline, not on pull
requests. The command, `bun run --cwd packages/the-storm test:smoke`,
explicitly selects `tests/e2e/plugin.e2e.test.ts` and
`tests/e2e/server.e2e.test.ts`: startup, plugin loading, client connections and
basic protocol interactions. Keep these files small. The lane builds the
plugin without building the native client and has a ten-minute timeout,
including setup.

Two more nightly workflows run the gameplay suite (`test:e2e`,
`paper-e2e-nightly`) and the all-module suite (`test:full`,
`paper-full-nightly`). They are a trial that measures cost and failure rate:
their failures appear in [Test Engine](https://tests.tailnet-1a49.ts.net/runs)
and do not fail the night.

Startup, restart, load and native-client acceptance, and proof for a change
before it merges, stay the committer's responsibility outside CI. Run one only when it directly proves the change (root `AGENTS.md`),
and record the command and result in the PR's verification evidence. These suites stay in
the `excludedSuites` of `ci-tests.json`, outside both the `ci` and `extended`
test tiers of the repository-wide rule (root `AGENTS.md`): they need a real
Paper server or native client, which neither tier starts.

Whole-match bot, war and duel simulations carry the JUnit tag `simulation`.
Gradle's PR `test` task excludes the tag. The `:sndbots:simulationTest`,
`:war:simulationTest` and `:arena:simulationTest` tasks run in the
`extended` tier (`test:extended:jvm`, nightly
`ci-extended-verify` on `main`). Run them locally only when a change to bot
behavior, match rules, kits or shipped maps needs a whole match to prove it.

```bash
cd packages/the-storm/plugin
mise exec -- gradle :sndbots:simulationTest
mise exec -- gradle :war:simulationTest
mise exec -- gradle :arena:simulationTest
```

Tag a new test `simulation` when it plays whole matches or long scenarios
rather than checking one unit of behavior.

The war lab fights automaton wars on a synthetic town without a Minecraft
server, and prints a scorecard for each seed. The same seed always gives the
same battle:

```bash
cd packages/the-storm/plugin
mise exec -- gradle :war:lab --args="drill --seeds 8 --replay /tmp/replays"
```

The courses are `drill` (attackers alone), `craters` (the same under
shellfire), `battle` (two sides) and `shelled` (two sides under shellfire).
`--size`, `--gear`, `--every` and `--radius` change a course, `--from` picks the
first seed, and `--threads` goes up to 4. `--replay` writes each battle as JSON
and as an HTML page to open in a browser. Blasts hurt both sides and sappers carry
their charges; engineers, turrets and beasts are missing. The bodies, blows and
blocks are simulated, so compare lab runs with each other and confirm a result
on a real server.

Automatons plan on the map made before the battle, and each one's `Pilot` then
finds the way over the blocks as they are now. On the scorecard, `Searches a
second` is what that costs, and `Kept the map's way` counts the plans for which
it found nothing better.

An automaton digs or builds its way only to its own post, and only when it
cannot walk there at all, which it finds out by looking at everywhere it can get
to (`Reach`) and not by a search that ran out of budget. If it cannot walk to
anything else, such as an enemy, it goes to its post instead, and the trace
shows `DISCONNECTED`. Looking takes as many thoughts as its allowance for a tick
requires (`Floods`). Friends who are cut off together share the answer, and one
of them makes the way for those within 32 blocks. They wait no longer once it
dies, is sent elsewhere, has to fight or takes far too long. An automaton looks
again after every block.
It works with its own tools at a player's speed, begins each life with 16
blocks and keeps what it digs up, to 64. It leaves alone the block a friend
stands on, the cells its friends are about to walk through, and any block that
holds back water or has water in it.

The plugin and client each run build, typecheck and lint in order under
separate Turbo cache keys. Changes to shared build logic or the client wire
codec invalidate both chains. The JVM suite (`test:ci:jvm`) waits for both.
The TypeScript tools chain (`typecheck:ts`, `lint:ts`, `test:ci:tools`) keeps
the workspace dependencies its imports need.

The disposable fixture plugin enables before TheStorm to prepare its synthetic
worlds. It releases shared plugin resources on TheStorm's disable event, before
the product classloader closes; later fixture shutdown does not repeat cleanup.
Real-Paper fixture verification must inspect the final server log after shutdown,
including unused fixture handlers whose product classes resolve lazily.
Require exactly one `Released synthetic fixture resources` marker during server
shutdown, before TheStorm's database pool starts closing and before the later
fixture disable. The final log must contain no fixture-shutdown or linkage errors.

World-scoped RCON fixtures use namespaced vanilla commands such as
`minecraft:tp`. The unqualified `tp` command shares the plugin's administrative
command surface and can lose the selected dimension through console dispatch.
Wait for client chunks before moving newly connected bots or asserting entity
tracking; the Mineflayer spawn event precedes chunk delivery.

Mineflayer 4.39.0 carries the root dependency patch for its
[upstream tick-end fix](https://github.com/PrismarineJS/mineflayer/pull/4137).
Paper 26.3 requires clients to finish each movement tick; the patch sends the
protocol's `tick_end` after movement, including while chunks are loading.
Remove it when a published Mineflayer release includes that fix and the
real-server smoke suite passes against that release.

From the repository root, build the plugin and run the desired server suite
with Docker available:

```bash
bun run --cwd packages/the-storm build:plugin
bun run --cwd packages/the-storm test:smoke # the light CI selection
bun run --cwd packages/the-storm test:e2e   # extended gameplay
bun run --cwd packages/the-storm test:full  # all modules together
bun run --cwd packages/the-storm test:load  # 20/50/100-bot load profile
STORM_CAPACITY_MAP=apex-expanse bun run --cwd packages/the-storm test:capacity
STORM_CAPACITY_MAP=apex-expanse bun run --cwd packages/the-storm test:capacity-native
```

Native-client acceptance uses
`bun run --cwd packages/the-storm test:client-native` on a machine capable of
running the Minecraft client. Sandbox gameplay scenarios use
`toolkit mc playtest run packages/the-storm/playtests/` against `storm-dev`;
follow the repository's `minecraft-harness` skill for sandbox ownership and
cleanup. These checks are also committer-run.

### External servers

Setting `STORM_E2E_HOST` runs `test:smoke`, `test:e2e` or `test:full` against
an already-running Paper server instead of a local Docker container. No Docker
CLI or `host.docker.internal` is involved. `tests/e2e/harness/external/inputs.ts`
validates every input before the first test and names every missing or
malformed one.

| Variable                                         | Required                   | Meaning                                                                                                    |
| ------------------------------------------------ | -------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `STORM_E2E_HOST`                                 | always                     | Server DNS name or IP for game and RCON traffic                                                            |
| `STORM_E2E_GAME_PORT`, `STORM_E2E_RCON_PORT`     | always                     | TCP ports                                                                                                  |
| `STORM_E2E_RCON_PASSWORD`                        | always                     | RCON password, at least 16 characters                                                                      |
| `STORM_E2E_BRAIN_HOST`, `STORM_E2E_BRAIN_PORT`   | always                     | The fake brain (`tests/e2e/harness/fake-brain.ts`) the server was booted against; its control routes       |
| `STORM_E2E_FILES_URL`, `STORM_E2E_FILES_TOKEN`   | one transport              | Origin and bearer token of the server files service (below)                                                |
| `STORM_E2E_LOG_FILE`, `STORM_E2E_STORM_DATA_DIR` | one transport              | Shared folders: Paper's `logs/latest.log` and `plugins/TheStorm`, as the Woodpecker smoke lane mounts them |
| `STORM_E2E_QUERY_PORT`                           | every profile except `e2e` | Paper's UDP Query port, read by the public-status test                                                     |

The server must be booted fresh for that one run: staged for the suite's
profile exactly as `tests/e2e/gameplay-fixtures.ts` and
`tests/e2e/prepare-sidecar.ts` stage it, with the fake brain reachable before
Paper starts, and never reused. Two tests that need local Docker report as
skipped: active enforcement boots its own second server, and the Flight
Recorder diagnostic reads the container's cgroup and copies the JFR file out.

The server files service lets a runner read the server's log and TheStorm data
without sharing its disk. Run it beside Paper with `/data` mounted read-only
and the same uid or group as Paper:

```bash
STORM_E2E_SERVER_DATA_DIR=/data STORM_E2E_FILES_PORT=18082 \
  STORM_E2E_FILES_TOKEN=<token> bun tests/e2e/harness/external/files-service.ts
```

It answers `GET /v1/server-files/<path>` for `logs/latest.log` and files under
`plugins/TheStorm/` only, requires `Authorization: Bearer <token>`, and refuses
symlinks that leave `/data`. It is test-only and never ships in a server image.

### Sandbox qualification

Delivery's `minecraft/sandbox` qualification environment runs the extended
suites as deployment stages, outside CI, through one entrypoint:

```bash
bun run --cwd packages/the-storm qualify:sandbox \
  --report /evidence/qualification.json \
  --server-image docker.io/shepherdjerred/the-storm-server@sha256:<digest> \
  --source-revision <40-character commit SHA> \
  --suite e2e --suite full
```

Each named suite runs in order against its own freshly booted server, declared
by `STORM_QUALIFY_<SUITE>_{HOST,GAME_PORT,RCON_PORT,RCON_PASSWORD,BRAIN_HOST,BRAIN_PORT,FILES_URL,FILES_TOKEN}`
plus `STORM_QUALIFY_FULL_QUERY_PORT`. Each suite sees only its own variables as
the `STORM_E2E_*` inputs above, and only the files service transport is
accepted. Before a suite starts, the entrypoint claims its server by creating
the `storm_qualified` scoreboard objective over RCON; a server that already
served a run refuses the claim, so a retry needs a new server. A failing suite
does not stop the later ones.

| Suite  | Script      | Profile | Ceiling     |
| ------ | ----------- | ------- | ----------- |
| `e2e`  | `test:e2e`  | `e2e`   | 60 minutes  |
| `full` | `test:full` | `full`  | 120 minutes |

At its ceiling the suite's process group is stopped and the suite records an
error. Exit status 0 means every suite passed; 1 means the report records a
failure; 2 means an argument or variable was missing or malformed, nothing ran
and no report was written. A missing report is always an execution error. The
report file must not exist yet; evidence is never overwritten.

`tools/sandbox-qualification/report.ts` defines the report and validates it
before writing:

| Field                                            | Meaning                                                                                 |
| ------------------------------------------------ | --------------------------------------------------------------------------------------- |
| `schemaVersion`                                  | `1`                                                                                     |
| `sourceRevision`                                 | Commit the suites ran from, as declared                                                 |
| `serverImage`                                    | `docker.io/shepherdjerred/the-storm-server@sha256:…` under test, as declared            |
| `outcome`                                        | `passed` exactly when every suite passed, else `failed`                                 |
| `startedAt`, `finishedAt`                        | UTC ISO-8601 timestamps                                                                 |
| `durationMs`                                     | Whole run                                                                               |
| `suites[].name`, `command`                       | Suite and the package script it ran                                                     |
| `suites[].target`                                | `host` and `gamePort` of its server; credentials are never recorded                     |
| `suites[].outcome`                               | `passed`, `failed` (tests failed) or `error` (claim refused, ceiling, no Vitest report) |
| `suites[].exitCode`                              | Vitest's exit code, or `null` when it never started or was stopped                      |
| `suites[].tests`                                 | `total`, `passed`, `failed`, `skipped`, `todo`                                          |
| `suites[].failures[]`                            | `file`, `test` (full name, or `null` for a file-level error), `messages`, `durationMs`  |
| `suites[].skipped[]`                             | `file` and `test` of every skipped test                                                 |
| `suites[].error`                                 | Why the suite errored or failed beyond its failing tests, else `null`                   |
| `suites[].startedAt`, `finishedAt`, `durationMs` | Per-suite timing                                                                        |

A suite passes only when Vitest exits 0, no test or file failed, and at least
one test passed.

## Command catalog

Every root command is described once, in a language-neutral catalog:
`plugin/modules/<module>/src/main/resources/commands/<module>.yml` for each
module's commands and `plugin/core/src/main/resources/commands/categories.yml`
for the `/help` categories. An entry names the command, its aliases, its
`/help` category, its docs page under `docs.ts-mc.net/commands/<page>/`
(player commands only), its audience (`player` or `staff`), a one-line
summary, its usage forms and up to four guide lines. `aliases` and `guide` may
be left out; every other key is required and unknown keys fail. The
ts-mc-docs site reads the same files for its command tables.

Modules register roots through `ModuleContext.commands(registrar)`, which takes
the description and aliases from the catalog and adds `help` and `?`
subcommands that print the entry. A root that takes free text (`/ticket`,
chat channels, staff tools) answers help only when the whole text is `help` or
`?`. The safety gate audits exact help calls on registered labels as read-only
commands. Longer text follows the regular moderation path, so `/ticket help I'm stuck`
still files a ticket. Labels that must replace
a vanilla or other plugin command register each label separately with
`registerEachLabel`. Startup fails when a registered root has no entry, when a
label appears in two modules, or when a file breaks the schema. `/help` renders
the same catalog, filtered by each command's own requirement and rollout.

## Essentials command surface

`/docs` opens a documentation book with a contents page, website links,
and guidebook pickup. `/docs list` and `/docs <topic>` show the same links
in chat. `/docs <topic> book` gives a personal reading copy in survival.
Players can move it within their inventory or drop it to discard it.
Edit topic copy and links in
`plugin/modules/essentials/src/main/resources/guides/field-guides.yml`.
The docs site reads that same resource to publish the field guides.

`/guide` opens the same welcome book delivered by the starter kit. It is optional
and available to every player; successful opens record `guide_opened` analytics.
The three shipped pages cover getting started, protecting a home, and finding
quests or help. Join chat stays quiet; `/guide` is how a player opens the book.
New players receive iron tools, one bed, sixteen cooked porkchops, and the book.
The windmill spawn faces outward toward town.

The arrival dialog opens after that spawn teleport. It asks the player to choose
a biome or explore spawn, lists twelve biomes, and has an **Explore Spawn**
exit. A new Travel Compass starts with 15 free trips in the last hotbar slot, else
the right-most empty hotbar slot, else the first empty inventory slot; it never
displaces an item and stays out of the first hotbar slot while there is room,
because holding it turns clicks into the biome picker. Either
mouse button reopens the picker. A successful compass trip spends one charge.
A miss, disconnect, or cancel spends nothing, and `/rtp` does not spend it.
The player may move the compass anywhere in their own hotbar and inventory, and
reconciliation leaves it there, collapsing any copies to one. It cannot enter a
container, bundle, crafting grid, armor or offhand slot, is not moved by
sorting, and does not enter graves. Dropping it puts it away: the item leaves,
its trips stay, and the saved `stowed` flag keeps it out through reconnects and
respawns until `/travelcompass` brings it back. A player who already finished
the compass stays finished. Existing active compasses received seven additional
trips when the allowance increased.

The first five deaths outside sealed worlds and arenas each leave a Return to
Death Point recovery compass. It takes the eighth hotbar slot, else
the right-most empty hotbar slot, else an inventory slot, else drops at the
player's feet; it never displaces an item, and
sorting leaves it in place. Using it teleports to the death point for free; only
the player it was made for can use it, so a dropped one is no route to their grave.
Arena sessions and sealed creative worlds own their player inventories. Onboarding keeps
the entitlement pending there without reserving hotbar slots, changing items,
blocking inventory actions, or opening its dialog. It reconciles the ordinary
inventory after the player leaves the sealed world.

The console-only `storm-maintenance begin <owner>` atomically checks for human
players and closes login admission when empty. Its versioned JSON response
follows `maintenance-status.json`. Vanished humans count; NPCs do not. Repeating
the same owner is safe. `storm-maintenance end <owner>` reopens admission only
for that owner. Maintenance that stops the always-running server uses this gate
first; a restart clears the in-memory gate.

The Storm implements the selected EssentialsX-style surface inside its own
Essentials, Chat and Mail modules. Commands that name a player resolve the
account name first and, when that misses, the player's nickname. `/help` shows
the sender's permitted commands, and `/help <command>` shows usage. A camp is
stored under its founder's account name. An accepted `/tpa` or `/tpahere`
lands even when the destination is claimed; building there still needs an
invite.

| Audience                       | Commands                                                                                                                                                                                      |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Players, existing travel       | `spawn`, `home`, `homes`, `sethome`, `delhome`, `warp`, `back`, `rtp`, `tpa`, `tpahere`, `tpaccept`, `tpdeny`, `tpacancel`, `tptoggle`                                                        |
| Players, identity              | `nick`, `realname`, `msgtoggle`, `rtoggle`                                                                                                                                                    |
| Players, communication         | `msg`, `r`, `ignore` (`block`), `ignorelist`, `unignore` (`unblock`), `mail`                                                                                                                  |
| Staff, destinations            | `setwarp`, `delwarp`, `setspawn`, `settpr`, `warpinfo`, `renamehome`                                                                                                                          |
| Staff, visibility              | `seen`, `whois`, `near`, `invsee`, `enderchest`, `socialspy`, `vanish`                                                                                                                        |
| Staff, teleport administration | `tp`, `tphere`, `tpo`, `tpohere`, `tppos`, `tpall`, `tpoffline`, `world`                                                                                                                      |
| Staff, additional travel       | `tpacancel <player>`, `tpauto`, `tpaall`, `top`, `bottom`, `jump`                                                                                                                             |
| Staff, moderation              | `kick`, `ban`, `tempban` (`tban`), `unban` (`pardon`), `banlist` (`bans`), `warn`, `history`                                                                                                  |
| Staff, jail and IP moderation  | `setjail`, `deljail`, `jails`, `jailedplayers`, `jail`, `unjail`, `togglejail`, `banip`, `tempbanip`, `unbanip`                                                                               |
| Staff, player administration   | `fly`, `speed`, `god`, `heal`, `feed`, `gamemode`, `rest`, `ptime`, `pweather`, `suicide`                                                                                                     |
| Staff, server administration   | `time`, `weather`, `thunder`, `broadcast`, `broadcastworld`, `kickall`, `give`, `spawnmob`, `spawner`, `remove`, `kill`, `sudo`, `unlimited`, `powertool`, `powertoollist`, `powertooltoggle` |
| Staff, bounded world effects   | `tree`, `bigtree`, `break`, `burn`, `ext`, `ice`, `lightning`, `fireball`, `firework`, `antioch`, `nuke`, `beezooka`, `kittycannon`                                                           |
| Staff, diagnostics             | `gc`, `ping`, `list`, `playtime`, `getpos`, `compass`, `depth`, `essentials status`                                                                                                           |

`/warn <player> <reason>` (`thestorm.essentials.warn`, operators by default)
works on online and offline players, named by account name, nickname or UUID;
a player who has never joined is refused. The warning is written to the
Essentials moderation log first. An online player then sees it in chat and as
a title; an offline player sees it five seconds after their next join. Each
warning is shown once, and `/history <player>` lists it with its issuer,
reason, time and whether the player has seen it. Warnings change no ban
standing, stay out of the moderation history the agent module reads for
triage, and never feed the agent's chat ladders, so nothing escalates from them
automatically. Each warning also DMs the owner (`discord.yml`
`owner.discordUserId`, template `messages.staffWarning`) with the target, the
issuer, the reason and whether it was shown now or waits for the next join.
That DM is a notification only. When Discord is off or the DM fails, the
warning still stands, the failure is logged, and
`thestorm_warning_owner_alerts_total{outcome}` counts `sent`, `failed` and
`unavailable`.

Chat channels are Global (`/g`), War (`/war`, `/wc`), Staff (`/sc`) and Town
(`/tc`), which a player can focus with the bare command, plus two that belong
to a match and are reached one message at a time: Team (`/t <message>`) and
Dead (`/dead <message>`). Town, Team and Dead are membership channels: the
module that owns the group registers who is in it through the chat module's
`ChannelRegistry` and cancels the returned `Subscription` when it disables.
The same registry takes routers, which may redirect a player's line before it
is checked (a leading `@` to the team, a dead player's Global to Dead), and
taps, which hear every delivered channel line. NPCs talk through `NpcChat`,
under the same rules as players and never relayed to Discord.

First join silently delivers the once-only starter supplies and welcome book,
retaining durable delivery receipts and recovery. `/kit` (`/kits`) only
explains them: it lists the starter kit from `essentials.yml` and points to
`/arena kit` and `/snd kit`; it never gives items.

`/ignore <player>` (`/block`) accepts anyone who has joined, online or not, and
bare `/ignore` or `/ignorelist` lists your ignores. Chat publishes the
`core.players.IgnoreLookup` service: `/tpa` and `/tpahere` from an ignored
player are refused with the same neutral "not delivered" reply `/msg` gives,
and an ignored player's `/pay` still lands without notifying the recipient.
Staff are never ignored. `/tpacancel` (`/tpcancel`) withdraws your own pending
requests; staff add a player name to clear every request to or from them. Players can visit named warps; creating and deleting
warps requires staff permission. Kit administration, virtual workstations and
item utility commands are outside this surface.

New staff permissions are `thestorm.essentials.<command>`, defaulting to OP.
Player identity nodes default to everyone. Acting on another player with a
player administration command requires its `.others` node. Changing someone
else's nickname requires `thestorm.essentials.nick.others`.
Inventory inspection defaults to viewing: `/invsee <username> edit` and
`/enderchest <username> edit` additionally require the corresponding `.edit`
node. Left clicks swap actual items only after the audit commits and both
players, permissions, cursor and slot are checked again. Shift clicks and
drags cannot extract the displayed copies.

`thestorm.essentials.vanish.see` permits seeing vanished staff. Vanish persists
across restarts and hides players from ordinary tab lists, suggestions,
private-message lookup and Discord join/quit and online-player output.
Removing vanish permission or disabling the staff gate reveals online staff.
`tpo` and `tpohere` also require `thestorm.essentials.teleport.override` to
bypass registered teleport guards and land entry checks. Sealed worlds,
world borders and safe landing checks still apply. Ordinary administrative
teleports are immediate and free, with guards and protection retained.
`sudo` dispatches with the target player's existing permissions.
Console and RCON keep the vanilla syntax for commands shared with Minecraft;
in-game staff use the usages shown by `/help`.

Mass operations and destructive effects require repeating the identical
command within the configured confirmation interval. Changed targets require
another confirmation. Staff actions and identity changes have durable audit
rows. Spawn and RTP origins, jail sentences, IP bans, logout locations and
vanish state live in SQLite; commands never rewrite repository-owned YAML.
Jail sentences preserve the return location, survive restart and expire
through the online enforcement sweep. Jailed players retain communication
commands while travel and item/world interactions are blocked.

`/reset <player>` returns an online or offline account to its first-join state
for new-user playtesting. The console, players with the default-false
`thestorm.reset` permission and the accounts in `reset.yml`'s `alwaysAllowed`
list may run it, independent of the staff-tools rollout. `alwaysAllowed` holds
XiguaJerred, so he keeps `/reset` after resetting himself even though a reset
erases his LuckPerms user data; add testers there rather than granting the
permission node. Online players are matched by exact name first, then any
account that has joined before. Repeat the identical command to confirm. The
target is kicked while vanilla files, TheStorm state, mutable ownership and
direct LuckPerms user data are erased. Login stays closed until the complete
reset succeeds, and interrupted resets resume on startup; until those stored
markers load after startup, every login is refused. Product analytics,
CoreProtect world history and legacy (OG) status, archived or staff-granted,
are retained; physical world edits are not rolled back.

`/mail` lists reward deliveries and player letters separately. Existing reward
claims remain `/mail claim <reward-id> <choice>`. Letters use
`/mail send <username> <text>`, `/mail read <letter-id>`,
`/mail reply <letter-id> <text>` and `/mail delete <letter-id>`.
Reading opens a virtual book with literal text, without adding an item.
Only the recipient can read or delete a letter. Sending commits before
notification and respects ignores, mutes, message preferences and repeat
filtering. A full inbox refuses new letters without evicting existing ones.

Owned limits are in `server/owned/plugins/TheStorm/expansion.yml`: 2,000 Unicode
code points per letter, ten seconds between sends, 100 active letters per
inbox, 64 entities per operation, 32 blocks of effect radius, 16 blocks of jail
radius and 30 seconds for confirmation. Managed rollout declarations live in
`packages/feature-flags/src/managed-flag-inventory.json`:

| Flag in namespace `the-storm`      | Fallback | Production | Beta |
| ---------------------------------- | -------- | ---------- | ---- |
| `the-storm-staff-tools-enabled`    | false    | true       | true |
| `the-storm-identity-enabled`       | false    | true       | true |
| `the-storm-letters-enabled`        | false    | true       | true |
| `the-storm-ip-enforcement-enabled` | false    | false      | true |

IP enforcement additionally requires a verified public address forwarded by
a trusted private PROXY-protocol peer. Private, loopback, link-local,
multicast and shared carrier addresses cannot become ban targets. An enabled
IP gate rejects unverified connections and unavailable login checks. The
server image accepts PROXY protocol; `mc-router` supplies it for Java connections and Geyser forwards
Bedrock client addresses.
NodePort services preserve source addresses with `externalTrafficPolicy: Local`.
Backend gameplay ingress is restricted to the router, with Bedrock UDP and
existing management ports preserved. Roll out router and backend together;
the staff and IP flags are independent of that network change.

## Skills

The `skills` module replaces the launch set of mcMMO skills with eleven
persistent skills: Mining, Woodcutting, Excavation, Herbalism, Fishing, Swords,
Axes, Archery, Unarmed, Acrobatics and Repair. Each level is earned on a
1–1000 scale; power level is the sum of those levels. `/skills` shows progress,
`/skills <skill>` shows XP to the next level, and `/skills top` shows the
power-level leaderboard. Other modules register XP multipliers through the
`XpBoosts` port (`skills.app`). Boosts stack by multiplying and show by name
in the XP breakdown. The state lives in the shared SQLite database;
historical mcMMO player data is archived rather than migrated. The activation
resets plugin progression while preserving worlds, builds, and vanilla inventories.

Gathering and Fishing gain a capped extra-drop chance, combat skills gain a
capped bonus against eligible mobs, and Acrobatics reduces fall damage.
Right-click an iron block with a damaged tool in the main hand and its repair
material in the offhand to use Repair. Spawner-created, scripted quest and
arena mobs and non-mob entities do not give combat XP. Mature player-planted
crops, harvested berry bushes and cave vines, naturally grown stalks, melons,
pumpkins, and other farmable plants, and trees grown from player-planted
saplings earn XP and trigger passives and active abilities (tree growth clears
stale markers at generated coordinates). Directly placed logs, ores, excavation
blocks, flowers, and farmable plants, as well as fertilized flowers and grass,
stay ineligible across restarts through the `skills_placed_block` table. Block
markers follow pistons, falling blocks, and Enderman movement.
The module is enabled alongside retirement of the old mcMMO plugin.

## Titles

The `titles` module derives each chat title from live progress (skills, power
level, tracks, playtime, advancements, quests and Mob Arena waves) and supplies
the chat prefix through chat's `PrefixRegistry`. `titles_unlocks` records when a
player first held each title. An unlock check compares live progress with those
rows, one check per player at a time, on join, an advancement, a skill level-up,
a track purchase or load, a quest completion or load, a cleared arena wave, and a
new playtime hour (checked each minute). Progress restored on join or load is
recorded quietly with `backfilled` set; progress earned while online is
announced to that player alone with an on-screen title, a sound and an
`[Equip]` chat line. A title whose source is still loading (tracks or quests
right after join) is neither unlocked nor locked yet.

Newcomer records the player's first join without an unlock notice. The chat
hover, title menu, and title list show the earn date or "Date unknown" for
titles whose date could not be established. `titles.yml` sets the required
`timezone` for display. An equipped title the player no longer holds shows as
Newcomer without changing the stored choice.

Permission titles are held while the player has their node. The module
registers each node with default `false`, so operator status alone never grants
one, and rechecks an online player when LuckPerms recalculates their
permissions (`UserDataRecalculateEvent`): a grant is announced and a removal
drops the equipped prefix at once.

| Permission              | Default | Grants                                                  |
| ----------------------- | ------- | ------------------------------------------------------- |
| `thestorm.titles.staff` | false   | Staff title ("Storm staff" hint)                        |
| `thestorm.titles.admin` | op      | `/title og reset <player>` (reset someone's OG wording) |

Give staff the title through a LuckPerms group:

```text
lp group staff permission set thestorm.titles.staff true
lp user <name> parent add staff
```

### OG title

Legacy players (`returning`'s `LegacyPlayers`) hold the `og` title while the
managed flag `the-storm-legacy-titles-enabled` is on for them. The flag is read
per player through `ManagedGameplay` and has no outage default: while it cannot
be read the legacy source counts as still loading, so a recorded OG title stays
shown and equippable but nothing new unlocks. A legacy player's first check
records it quietly as backfilled; a staff grant seen while they play is
announced. A flag turned off, or a revoked grant, shows Newcomer in its place.

| Command                    | Permission (default)         | Result                                              |
| -------------------------- | ---------------------------- | --------------------------------------------------- |
| `/title og <text>`         | none (legacy, flag on)       | Saves the wording and equips `og`                   |
| `/title og reset`          | none                         | The OG title reads "OG" again                       |
| `/title og reset <player>` | `thestorm.titles.admin` (op) | Clears another player's wording (online or offline) |

`CustomTitleText` accepts 1-16 characters of `[A-Za-z0-9 '&!?.-]` after
trimming, with no repeated spaces, and rejects anything else with the reason.
The wording is stored in `titles_custom` (cleared by `/reset`) and rendered as
a plain text component in the `og` title's fixed gold, bold style, so the
strict MiniMessage serializer escapes it; it is never parsed as MiniMessage.
Chat, the hover card, `/title list` and the menu all show it.

## Spells

The `spells` module's spells are items: a reusable focus bound with
`/spells bind <spell>`, gated by Spellcaster tier (and, for quest-only
spells, `thestorm.spells.learned.<id>`) and paid in reagents, or a single-use
scroll. `/spells` opens a chest menu with one tab per tier, pages of that
tier's spells (tier, reagents, cooldown remaining and whether the viewer may
use each), and click-to-bind. `/spells list [page]` is the same list in chat,
ten spells a page. Treasure scrolls are drawn by tier weight (I 5, II 4,
III 3, IV 2, V 1) through the `SpellScrolls` port.

`server/owned/plugins/TheStorm/spells.yml` is parsed in two steps: the
document strictly, then each `spells.<id>` entry as the settings record its
`SpellKind` declares (`StrictYaml.convert`). An unknown, missing or empty
spell, or any bad field, stops the module and names its path.

Spells that outlast their cast use `Toolbox.lasting()`, ticked every server
tick: `auras()` (zones fixed at a point or following the caster that pulse on
the creatures inside, including guard-checked clouds), `strikes()`
(telegraphed volleys landing in waves), `modifiers()` (transient attribute
modifiers keyed `thestorm:spell_<id>`) and `strides()` (per-tick movement
buffs). Damage buffs (reflect, ignite, extra damage taken) live in
`SpellState.buffs()`, with their pure rules in `domain/lasting`. Every one of
them acts as its caster through `Guard` and `Harm`, ends when its caster
leaves, dies, is silenced or enters a sealed world, and ends at shutdown;
joining strips any spell modifier a crash left.

### Adding a spell

1. Add the constant to `domain/SpellKind.java` with its settings record, for
   example `FROST(SpellSettings.Freeze.class)`. A spell with new numbers adds a
   record to `domain/config/SpellSettings.java` that bounds every field in its
   compact constructor; a field naming a block it places or looks for is
   returned from `placedBlocks()` or `soughtBlocks()`, so enable checks it.
2. Write `adapter/paper/spell/<Name>.java` implementing `Spell`: `prepare`
   finds targets and checks protection without changing anything, and the
   returned `Effect` acts. Add one line to the factory table in `Spells`
   (`with(SpellSettings.<Record>.class, <Name>::new)`); the module refuses to
   start while a kind has none.
3. Add the `spells.<id>` entry to `spells.yml` with every key. A cooldown group
   shared on purpose is declared in `SpellsConfigTest.COOLDOWN_FAMILIES`.
4. Add the advancement: one `spell(out, "<id>", new Copy(...))` line in the
   advancements module's `Catalog.java`, then write its datapack file with
   `bun run --cwd packages/the-storm advancements:spells` (`lint:ts` runs
   `advancements:spells:check`, and `CatalogTest` matches the files to every
   `SpellKind`).
5. Run the spells tests. `SpellGuardTest` casts every kind through the real
   cast flow, in the wilderness and as an outsider inside a claim. A cast that
   throws, or that changes a claimed block, the other player or the animal,
   fails; so does a wilderness cast that does not go off, unless the spell is
   listed in `REFUSED_IN_THE_SCENE` with the reason the scene cannot set it
   off. Its `SightWorld` stands in for the ray traces MockBukkit lacks.

<!-- Spells batch 2 -->

### Shared spell parts

Spells reach these through `Toolbox` and `SpellState`; each restores the
world and its creatures on its own.

- **Passable temporary blocks**: `TemporaryBlocks.eligiblePassable` and
  `placePassable` place `LIGHT`, `COBWEB` or `POWDER_SNOW` (the
  `PassableBlocks` allowlist; a settings record names them in
  `passableBlocks()`) where a creature may stand, with the same recording,
  crash recovery and revert as solid ones. `PassableBlockGuard` stops blocks,
  buckets, liquids, forming and physics from replacing a held block.
  `WispLights.follow` keeps a short-lived light at its owner's head.
- **Spell projectiles**: `SpellProjectiles.launch` throws a real projectile
  whose vanilla hit is cancelled; its `Harm.Blow` lands through
  `Harm.strike` as the caster. It never changes a block, drops nothing, is
  not saved with its chunk and vanishes after its lifetime.
- **Allies**: `Allies.around` returns the caster, online members of their
  town (the towns module's `TownMembership` port) and their tamed pets.
- **Mob control**: `MobControl.calm`, `flee` and `charm` hold a hostile mob
  for a while. The mob is restored on expiry, death, chunk unload, its
  caster leaving and plugin stop; a calmed mob saved by a crash wakes when it
  loads. Bosses, immune mobs, scripted NPCs and Citizens bodies are never
  controlled.
- **Position trails**: the ticker samples every player into
  `SpellState.trails()` four times a second (40 seconds kept); a trail is
  cleared when its player leaves or changes world.

<!-- Spells batch 4 -->

- **Summons**: `Summons.summon(caster, at, Spec)` spawns a caster-owned
  entity (Mirror Image's copies, Astral's body, Sentinel's turret, Swarm's
  bees, Earthguard's golem) with a lifetime, a per-spell cap (eight per
  caster in all, oldest dismissed first), a `Hurt` rule, an optional lure
  radius and a per-step `Behaviour`. A summon drops nothing, cannot be
  leashed, ridden, traded with or bred, enters no hive or portal, is not
  saved with its chunk (a crash leftover carries `thestorm:spell_summon`
  and is removed when it loads), and vanishes on expiry, chunk unload, its
  caster leaving, dying or changing worlds, and plugin stop. It never
  targets or hurts its caster, their allies or their other summons, and
  its hits are guarded as the caster's own; a luring decoy draws hostile
  monsters that target its caster.
- **Spell flight**: `SpellFlight.fly` (Skyfall) and `project` (Astral)
  set flight without spectator mode and store the restore state on the
  player as `thestorm:spell_flight`, so joining after a crash restores it.
  Flight ends, restoring game mode, flight flags, position (a spirit
  returns to its body) and visibility, on expiry, quit, kick, death, world
  change, silence, a sealed world, an arena session (`ArenaSessions`) and
  plugin stop. A spirit stays within its tether, enters only land its
  caster may build on, and cannot interact or cast.
- **Rebounding buffs**: `Buffs.Hook.Deflect` turns projectiles away
  (`DeflectListener`), `Overcharge` arcs the holder's next melee hit to
  hostile monsters, and `Share` passes part of the damage the holder takes
  to a linked creature. Reaction hits never react again.
- **Travelling zones and contagion**: `Auras.travelling` moves a zone a
  step each pulse (Vortex, Glacier); `Outbreak` spreads a curse from host
  to host up to a limit (Plague); `SpellState.sanctuaries()` holds
  Sanctuary's PvP-free, monster-free zones.

<!-- Spells batch 5 -->

- **Freezing**: `MobControl.freeze` (`ControlKind.FROZEN`) turns a mob's AI
  and gravity off, holds it still, and cancels damage it takes or deals; the
  gravity change carries its own marker, so a mob a crash saved frozen thaws
  when it loads. A frozen player is locked with transient movement, jump and
  mining modifiers plus an immune, harmless buff. The void, `/kill` and the
  world border reach through every spell shield (`Unblockable`).
- **Binds** (`Toolbox.binds()`, ticked every server tick): `skies()` gives a
  player rain of their own through `setPlayerWeather`, reset on expiry, quit,
  death, world change and shutdown; `tethers()` yanks a chained creature back
  past its leash as the caster's blow, so a claim or PvP breaks the chain;
  `projectiles()` holds vanilla projectiles still and lets each fly on with
  its own velocity, gravity and acceleration, never removing or copying one,
  with a marker for crash recovery.
- **Damage hooks**: `Buffs.Hook` also holds `Immune`, `Harmless`,
  `LastStand` (one lethal hit leaves the holder at a set health), `Accrue`
  (damage taken adds up and a share bursts back when the buff runs out) and
  `Smite` (melee hits call lightning). `BuffHooksListener` applies them;
  bursts and bolts land through `Harm` as magic damage that never feeds a
  tally or another bolt.
- **Temporary leaves**: `TemporaryBlocks.placeFoliage` places leaf blocks
  (named in a settings record's `foliageBlocks()`) `persistent=true`, and the
  revert recognises them after the server rewrote their distance or a
  dispenser waterlogged them (`Foliage`). Every other temporary block still
  passes the solid, inert block rules.

## Citizens NPCs

Upstream Citizens owns player bodies, skins and navigation for every scripted
NPC, including guards, trainers and quest givers. Storm retains dialogue,
schedules, combat rules and quest markers. `/stormnpc` owns Storm's commands;
Citizens retains `/npc`. Legacy mannequin bodies are removed only after
Citizens reconciliation succeeds. Citizens and CoreProtect jars are pinned
and checksum verified in [server/plugins.json](server/plugins.json).

Mineflayer is retained only as a real-client E2E dependency.
`tests/e2e/harness/rcon.ts` contains the test client's control protocol.

## Modules

Every module implements `StormModule` and is listed in `dist`'s `Modules`
(a test fails if one is missing). `plugins/TheStorm/config.yml` must name every
module under `modules:` with `true` or `false`; a missing or unknown key stops
the plugin. The repository owns that file; the plugin never writes it.
The shipped `config.yml` registers 36 modules and enables all of them. Every
module must also declare its player-reset cleanup or explicitly declare itself
stateless; startup fails if a module is omitted. This includes `creative` (the recovered plot world, which must already be loaded
with generator `TheStorm:creative`, and whose CoreProtect block and WorldEdit
history must stay on; players enter with `/creative` and leave with
`/creative leave`, swapping a stored survival body for an empty creative one;
`/creative claim`, `name`, `trust`, and `download` are the plot commands,
`/creative admin reserve <plot> <name>` holds an unclaimed plot for staff, and
`/plot` stays the survival shop rental),
and `rwf` and `rwfbots` (the rwf map world
is provisioned on live). RWF
creates or loads its declared owned void lobby before gameplay, retaining its
saved identity and terrain on restart. The boot check, the
full E2E lane and `dist`'s `ModulesTest` verify that exact enabled set, not a
count, so a production module replaced by a scaffold is caught. Existing
volumes must satisfy the one-time archive contract in
[server/README.md](server/README.md) before the image starts.

Storm Shards award ore drops only in chunks generated after the shards module
activates. Older chunks may contain player-placed ore from before provenance
tracking existed, so their ores stay ineligible. Mob drops are unaffected.

Inside a module, packages are layered:

| Package            | May use                                                                                                                                                                                                          |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `domain`           | The JDK, core's `Result`, and its own module's `domain` and `app` value types. No Paper, Adventure, jOOQ, Jackson, JDBC, network or other modules                                                                |
| `app`              | Use cases and the ports other modules may call                                                                                                                                                                   |
| `adapter.paper`    | Listeners and commands. Main thread only, so no JDBC, jOOQ, file or network I/O                                                                                                                                  |
| `adapter.db`       | jOOQ repositories over the module's own tables                                                                                                                                                                   |
| `adapter.files`    | Saved player-data readers. Capture server metadata on the main thread, then discover directories and read files on `ComputePool`; return value records to Paper callbacks.                                       |
| `adapter.citizens` | `rwfbots` only: its single package allowed to use Citizens, and only `net.citizensnpcs.api` and `net.citizensnpcs.trait`. Main thread only, like `adapter.paper`. `npcs` binds Citizens from its `adapter.paper` |

Modules reach each other only through the other module's `app` package, and
schedule main-thread work only through `core.schedule.Scheduler`. No class may
use `net.minecraft` or `org.bukkit.craftbukkit`, and `rwfbots.app` may not use
Paper at all because it drives bots from worker threads. ArchUnit tests in
`architecture/` enforce all of this.

## Friends

The `friends` module keeps mutual friendships, pending requests and two
per-player switches (`notify_online`, on unless changed; `tpa_auto`, off unless
changed) in memory, saving each change behind it; a failed save reloads every
friendship and refuses changes until the reload finishes. Players use
`/friend add|accept|deny|remove|list|requests|settings` (alias `/friends`);
limits come from `plugins/TheStorm/friends.yml`. Online and offline notices to
friends follow the server's join announcement, so a vanished player is never
announced.

Other modules read core's `Friends` port (`core.players.Friends`) with
`services().find(Friends.class)`: the module can be switched off, and then no
friend-based access applies. Friendship is evaluated when a check runs, never
copied into another module's stored roles, and never grants management powers.
`core.players.PlayerNameSuggestions` sends player names with online friends
first, then offline friends when the command accepts them, then other visible
online players. Online players are filtered through `PlayerVisibility.visibleTo`.
Clients may re-sort the suggestions.

## Player settings

[`contracts/player-settings.json`](contracts/player-settings.json) defines the
preferences exposed in `/settings`. Each entry names its key (`chat.messages`),
owning module, category, type (`bool`, `enum` with labelled choices, or `int`
with `min` and `max`), default, label, description, and any required permission.
The contract also declares which preferences can be edited from a future account
website. Core bundles the file and validates it at startup. Unknown or missing
fields, a default outside its type, or a key outside its module's namespace
stop the plugin from starting.

Modules keep their own storage and commands. While enabling, each one binds
its keys to `core.settings.SettingsRegistry` with a `SettingBinding` that
reads and writes through the same service its commands use, so `/msgtoggle`,
`/tptoggle`, `/shop toggle`, `/pvp`, `/sort` and `/settings` always agree.
After every module has enabled, the plugin completes the registry, which stops
startup if an enabled module left a key unbound or a key is bound for a module
that is off. A module whose config also names a default (`chat.yml`'s
`defaultChannel`, `qol.yml`'s sort defaults) checks it against the catalog with
`requireDefault`. Bindings explain when a preference is unavailable. For example,
Discord messages require a linked account and announcement switches require the
player to be online. Shortcuts open dedicated screens such as `/title`.

The `settings` module adds `/settings` (a chest menu of categories), `/settings
<key> [value]` and `/settings reset <key>`, with tab completion limited to the
settings the player has permission for. Menus use the shared
`core.ui.menu.Menus` for inventory handling, pagination and back navigation.

Open `/menu` (also `/ui`) for Here, Towns, Skills, Perks, Spells, Settings and
Menu style. Use `/menu inventory` for a standard chest menu or `/menu plain`
for text buttons. The first Java menu offers **Try the illustrated pack**.
The menu works immediately, and the download only starts if the player
chooses it. Declining the pack or a failed download saves the plain style.
Use `/menu illustrated` to try again. Bedrock uses simple dialogs that Geyser
can turn into forms, or the inventory style. `/settings settings.interface`
reads the same preference from the player's persistent data. Existing
progression commands still open their own screens.

Modules resolve `core.ui.StormScreens` from the service registry when a player
opens a `Screen`. Supply the title, body, named actions and optional Back
action. All views share pagination and one-use callbacks bound to that
player. The action's service must still check the current target, cost and
permissions, just as it does for a typed command.

**Hide me on LiveMap** saves the player's visibility in the Stats module. It
applies to the live player marker and removes the player from the location
lookup snapshots sent to Stats. The public map still shows server landmarks,
including shops, warps, public Stargates, quest givers, arena entrances, spawn
attractions and heritage sites. Town outlines show the mayor and residents
with links to their Stats profiles and The Storm forums.

Places from before the current world are in marker sets of their own, whose ids
start with `thestorm-old-`: historical towns that staff hold, the other heritage
sites and older Spawn holdings, Stargates with no known owner, and Creative
plots that staff or a 2016 plot owner hold without claiming them, wherever staff
moved the build. A place is in the old set or the current one, never both.
Giving a town a mayor or claiming a plot moves it.
`OldPlaces.hiddenByDefault` decides whether a new visitor sees them.

`core.ui.dialog.Dialogs` asks for numbers, text and confirmations with at most
two buttons, so Geyser can show them as Bedrock forms.

### HUD ownership

`core.hud.Hud` owns the player action bar, scoreboard assignment and boss-bar
visibility. Action-bar cues from a higher priority interrupt lower cues, which
resume when the interruption expires if they are still current. RWF takes
scoreboard priority over an arena, then the tracked quest. The HUD restores the
previous scoreboard, including its teams, when those requests end.

The HUD category in `/settings` controls the quest sidebar, combat countdown,
boss bars and personal sound cues. Skill-specific HUD toggles keep their saved
values. `/quests untrack` removes the tracked quest from the sidebar while
keeping its progress.

## Legacy players (`returning`)

The `returning` module knows which players are legacy (OG): they played The
Storm before its 2026 revival. It publishes the `LegacyPlayers` port
(`isLegacy`, `profile`, `grant`) for other modules; every call reads memory
only, so it is safe on the main thread. It also welcomes each legacy player
back once (below), so it is enabled after mail and towns.

| Command                         | Permission (default)            | Result                                                       |
| ------------------------------- | ------------------------------- | ------------------------------------------------------------ |
| `/legacy check <player>`        | `thestorm.returning.admin` (op) | Archived profile, staff grant, or not legacy                 |
| `/legacy add <player> [reason]` | `thestorm.returning.admin` (op) | Grants legacy status to a player the archives missed         |
| `/legacy remove <player>`       | `thestorm.returning.admin` (op) | Removes a staff grant; the archived roster cannot be changed |

`<player>` is an account name or UUID of someone who has joined since the
revival; `check` also finds an archived name or UUID that has not. Grants live in
SQLite (`returning_legacy_grants`), load once at enable, and survive `/reset`
because they record who the account is, not game progress.

### Welcome back

On join (`MONITOR`), a legacy player with no `returning_welcomed` row gets a
one-time welcome while the managed flag `the-storm-returning-welcome-enabled`
is on for them. It is personalised from the roster and the towns module's
`HeritageRead`:

1. the archived name (and the current one if it changed) and the year of their
   oldest archive; a staff grant is greeted by name only;
2. the OG title and `/title og <text>`, only while
   `the-storm-legacy-titles-enabled` is on for them;
3. the town they own now (`/town`), else custody towns that list them as a
   proven builder (open a `/ticket`), else their restored homes (`/homes`);
4. the `in-game` Discord invite and `/discord link <code>`;
5. their old forum name when the roster has one, with the forum registration
   page and **Private Support → Account Recovery**.

The module first posts the same text as a letter from The Storm
(`Letters.post`, sender `Letters.SERVER`, which skips the per-sender interval
but keeps the length and mailbox limits; sections are dropped from the end if
it would exceed `letterLength`), then records the `returning_welcomed` row,
then shows it in chat with clickable commands and links. If the flag cannot be
read, the letter is refused or the row is not saved, the next join retries the
incomplete welcome. A retry reuses any letter already posted. Once recorded,
the welcome is complete. Player and town names are inserted as plain text.
`/reset` clears the welcome record and the letter, so a reset account is
welcomed again. Legacy grants stay. Essentials leaves out its generic
"Welcome back!" line for legacy players.

`plugins/TheStorm/returning.yml` (required, no defaults) holds
`discordInviteUrl` (the registered `in-game` surface in
`promotion/discord-invites.json`) and `forumRegisterUrl`. Copy lives in
`copy/returning.yml`.

### Legacy roster

`plugin/modules/returning/src/main/resources/legacy-players.csv` lists every
account with a `playerdata/<uuid>.dat` in the published world archives
(`packages/ts-mc-docs/archive/catalog.json`), with the oldest archive holding
it, its newest archived name and its old forum name from
`packages/storm-forum/config/avatar-recovery.json`. The plugin parses it once
at enable and refuses to start if it is malformed. Regenerate it, never edit it:

```bash
bun run --cwd packages/the-storm legacy:roster --archives <cache-dir>
```

The generator downloads any archive missing from `<cache-dir>` (about 9 GB
in all), checks each against its published SHA-256 and reads only the player
files from each ZIP. It fails, listing the gaps, unless every player UUID in
`historical-homes.csv`, `historical-shops.csv`, `creative.yml`,
`heritage.yml` and `parcels.yml` is on the roster. Reviewed exceptions (name
corrections and non-player exclusions) live with their evidence in
`scripts/legacy-roster/manual-evidence.ts`.

## Java client controls

The Storm entry in the Java pause screen and Quick Actions opens Settings,
Help, Worlds, Quests and Skills. The same shortcuts are available through
`/shortcuts open <screen>`. The Server Links screen uses Java's built-in
link types and adds My Stats and Me on LiveMap for the signed-in player. The tab
list shows one header and footer to everyone: the server name, visible players
online and, while a seasonal event runs, that event's line. Player rows are plain
names, or the nickname when a player has set one.

Quest completion titles and area messages have their own preferences in
`/settings`. Area messages share the selection with `/areamessages`.
Disabling `the-storm-client-surfaces-enabled` restores the legacy links and disables quest completion titles and shortcut actions.
The native shortcut entry remains visible because the dialog tags load with the
datapack at server startup.

## Skylands

The `skylands` module creates and loads the `skylands` world itself during
startup, before `towns`, `world` and `qol` enable; it is never a Multiverse world, and
nothing else may load the world first. `SkylandsTerrain` picks the generator by
format, for both fresh worlds and subsequent restarts.

A fault in Skylands closes Skylands, not the server. The module logs the error, leaves
the world absent, refuses everybody through `WorldEntry` and declares the world missing
in core's `GeneratedWorlds`. Modules that name the world in their configuration skip it
then; any other missing world still stops startup.

The `layered-v1` format uses `LayeredSkylandsGenerator`. Its
density expands the Beta 1.7.3 Skylands port from Spottedleaf's OldGenerator
(MIT, see `NOTICE`) into multiple shelves, with adapted terrain, ores and structures.
The classic port and its upstream block-for-block tests remain as the density baseline.

`skylands.json` declares the world name, seed, format (`layered-v1` or `isles-v1`) and
`reset`, a counter that replaces the world when it rises. It is shared
between the Java startup lifecycle and the image's Python pre-start guard. The
classic-only YAML settings are retired rather than silently ignored. Spawn stays
on the selected shelf, with generated solid ground and clear headroom; respawn
spreading is disabled because surrounding columns may be void.
Other modules find the `SkylandsWorld` app port only while the world is loaded.
`ReplacedWorldData` clears what a module saved about the old world, once for each
replacement.

### Layered generation

Paper's early bootstrap reads the pinned built-in native structure bytes on
`ServerMain`, before the ticking `Server thread` exists. It passes an immutable
`SkylandsAssets` bundle into the plugin; the world lifecycle decodes only those
memory buffers into Bukkit snapshots on the primary thread. Missing or mismatched
assets fail startup. No template file/resource I/O or future waits run in the
Paper generation adapters.

`LayeredSkylandsGenerator.create(plugin, worldName, seed, assets)` prepares a fresh-world
generator before `WorldCreator` runs. This version expands the original Beta
density into separate shelves across y -28..259. Land biomes vary in three
dimensions; ores use depth within each island. Rare closed ocean vessels add
seabeds, water and shores without replacing the original islands.

Villages, mines and ancient-city ruins use deterministic 512-block feature cells.
Each cell has a clear perimeter and may remain empty when its terrain cannot
support a complete feature. Village buildings and city ruins reuse native Paper
26.3 templates, fitted individually to real shelves. Villages select complete
plains, desert, savanna, snowy or taiga architectural families from the local
climate, with native centres, farms, profession buildings and houses. City centres
assemble matching native jigsaw sockets before extending into additional ruins
and wall sections on surrounding shelves. Seeded searches choose their
positions, rotations and elevations. Bounded pathfinding connects accepted plots;
mines follow existing rock and can bridge actual gaps. There are no fixed demo
locations, district-sized terrain reservations or post-generation pastes. Template
coordinates describe reusable buildings, never world locations.

Native metadata preserves socket directions, names, targets and pools. Geometry
uses the occupied height rather than empty export padding; horizontal dimensions
retain the native coordinate system for socket alignment. Central platforms stay
above the fitted ground, and city sites require at least three native central-wall
connections. Sparse template cells
are valid empty standing space only inside the fitted footprint, with an actual
native floor beneath residents. Roads use continuous surfaces from the village's
native palette, with coherent wear at the verges and stairs across the supported
walking width. Gardens and irregular sculk/deepslate patches follow existing surfaces.

Plans are immutable and cached with bounded memory. Each population call writes
only its own chunk, including native loot snapshots, distributed village jobs,
villagers in the matching architectural style, native cats/golems/pen animals,
crop lights and cave-spider spawners. Native decoration is disabled in
a bounded halo around planned features; captured native trees are accepted only
as whole, chunk-local trees outside the planned buildings and routes. This prevents
later neighbouring decoration from overwriting completed paths.

The layered generator requires a fresh world directory; it is not an in-place
upgrade. Before Paper starts or image configuration is synced, the image refuses
existing Skylands terrain without a matching `.the-storm-skylands-generation.json`
identity on the data volume. A fresh dimension records that identity outside its
directory, allowing Paper to initialize it itself. Changed seeds, world names or
formats without a higher `reset`, and linked paths, fail startup. The guard never
deletes terrain or map data; a replacement moves both aside (see `server/README.md`).

The generator blocks vanilla villages, mineshafts and ancient cities in favour of
the adapted layouts. Trial chambers and strongholds are also blocked until
adaptations are available. Launch towers are placed manually. Standalone survival
progression remains uncertified.

Unit checks and extended real-Paper acceptance are separate:

```bash
mise exec -- gradle -p packages/the-storm/plugin :skylands:test :skylands:pmdMain :skylands:pmdTest :skylands:spotlessCheck :architecture:test :skylands:jar
python3 packages/the-storm/tools/skylands/native-preview.py --output /tmp/skylands-native-forward --seed 1731
uv run --script packages/the-storm/tools/skylands/audit-generated.py /tmp/skylands-native-forward
```

The extended fixture requires the local licensed Paper 26.3 build 223 and its
matching API in the toolkit/Gradle caches. It creates an isolated loopback-only
server through the production `SkylandsWorlds.open` lifecycle, validates its
generator and safe spawn, discovers one complete feature of each kind, generates surrounding chunks
and shuts down after saving. The requested plans, chunks, generator artifact hash
and saved-block audit remain in the output directory. Wait for
`PROCEDURAL_NATIVE_READY` and process exit before auditing. Use a different fresh
output with `--order reverse` to compare plans and saved feature digests, or
`--cell-x`/`--cell-z` to sample distant terrain. These extended checks stay outside CI.

`tools/skylands/catalog-native.py` regenerates the relative socket catalog from
the locally licensed Paper jar; it copies no binary structure assets. Pass
`--paper-jar` and `--output` explicitly, then run `:skylands:spotlessApply`. The
extended fixture exports `template-geometry.json`; its wrapped `templates` array
is the domain test fixture when native assets or geometry rules intentionally
change. Rebuild and regenerate fresh worlds after such changes.

### Skylands beacons

The beacons belong to the `layered-v1` world. In any later world, or while Skylands is
closed, the module places, protects and shows nothing.

The `skytravel` module runs after `qol` and uses its combat status. Terrain
generation does not place towers. The strict `skytravel.json` catalog names
their surveyed bases, launch pads, buttons and accessible entrances. Only
commissioned entries accept clicks or appear in LiveMap's Skylands beacon set.
The skytravel module redraws those markers when BlueMap reloads.

Stand on a beacon's three-by-three roof pad and press its stone button to launch.
Only the clicking survival player launches. A two-second countdown cancels on
leaving the pad, taking damage, entering combat, teleporting or disconnecting.
Passengers, vehicles, duplicate requests and players in combat are refused.
The managed `the-storm-skylands-launch-enabled` flag gates new launches only;
its production and beta defaults are on. Flag failures close
new launches. Flight recovery, expiry and landing cleanup do not read that flag.

The updraft reaches Y480, then grants up to 120 seconds of view-steered gliding.
Looking down slows horizontal travel for a controlled landing. Armour,
inventories and creative-flight permissions are untouched. Only fall damage is
ignored during the flight and its final descent, which lasts at most 30 seconds
after assistance expires. The first landing ends both privileges. Void death,
PvP and other survival damage stay normal. Grim's movement prediction checks are
paused only during assistance; combat checks and previously disabled checks
retain their states. Vanilla's floating-player kick is exempted only for that
active assistance lease; the server's `allow-flight` setting stays unchanged.
SQLite commits the lease before launch and preserves its
original absolute deadlines and 15-second cooldown across reconnects/restarts.

`tools/skylands/towers/beacon.ts` is the reusable build program; the reviewed
approach waypoints and biome palettes live beside it. Author against a complete
consistent world copy, retaining private captures outside Git:

```bash
python3 packages/the-storm/tools/skylands/author-towers.py --target sbx-abcdef --instance skylands-towers --workspaces /tmp/skylands-builds --phase prepare
# Inspect every site render before applying the compiled programs to the sandbox.
python3 packages/the-storm/tools/skylands/author-towers.py --target sbx-abcdef --instance skylands-towers --workspaces /tmp/skylands-builds --phase place
python3 packages/the-storm/tools/skylands/author-towers.py --target sbx-abcdef --instance skylands-towers --workspaces /tmp/skylands-builds --phase replay
```

The tool refuses live targets. Compile includes structural lint, placement
freezes the result, and replay compares exact saved blocks while accounting for
server-computed fence/pane connections. Walk the approaches and stairs, then
test launches in disposable copies before sealing the authored dimension for
the server's stopped-save transfer. Copying the parent world, player saves or
plugin databases back to production is outside that transfer's scope.

The extended native network check stays outside CI. On a disposable authored
copy with launches enabled, start ordinary survival clients through
`toolkit mc client start --target <sandbox> --name <name>`. Run all 36 neighbour
links in both directions (or one directed `--link H I1`) with:

```bash
python3 packages/the-storm/tools/skylands/verify-network.py --daemon-socket ~/.toolkit/mc/instances/skylands-towers/daemon.sock --target sbx-abcdef --clients BeaconPilot2 BeaconPilot3 --output /tmp/skylands-native-results
```

The check rejects live targets and clients belonging to another sandbox. It
clicks the actual buttons, steers native clients, observes server gliding and
landing state, checks health and inventory preservation, and retains private
position samples. Source-pad locks and off-pad parking prevent test clients
from blocking one another's buttons. Use fresh output directories for reruns.

### Skylands movement items

The `skygear` module owns Skyglass and what it buys: the Wind Charm, grappling
hooks, rope bridges, Updraft Jars and Updraft Vents. Every number and price is in
the strict `skygear.json`; names and messages are in the module's `copy/skygear.yml`.
Skylands modules hand out parts through `skygear.app.SkyMaterials`.

- **Items** carry their identity in persistent data on an inert vanilla item, with
  an `item_model` for the look. They cannot be crafted with, renamed or placed.
- **Skyglass** comes from light blue stained glass that Skylands generated, never
  from glass a player, piston or mechanism put there. `core.world.PlacedBlocks`
  tracks that, as it does for shard drops.
- **Trades** open through the NPC action `skygear.trade`. One click is one trade,
  paid from the inventory all at once or not at all.
  Until Skylands opens, the Skywright trades only with players who may enter it, as
  `core.world.WorldEntry` says. Afterwards everyone can trade.
- **Bridges and vents** have serial numbers. The `skygear_deployments` table says
  whether a number stands or is owed to its owner, and each chunk notes the blocks
  it holds. Chunks are made to agree with the table when they load, so a crash can
  neither lose an item nor leave two. A copy of an item that already stands is
  destroyed when used. If a world is reset, its owners get their items back.
- **Flight limits** apply in Skylands only: elytra wear faster, and rockets push for
  a shorter time with a rest between them. Wear stops at one point of durability, so
  a flight never destroys an elytra.

Staff use `/skygear give <player> <item> [amount]` and `/skygear trade`.
`bun run test:skygear-restart` tries trade, hook, charm, a bridge across a restart
and a replaced Skylands world, Skyglass from generated glass only, and the flight
limits on a disposable Paper server; build `TheStorm.jar` first.

### Skylands activities

The `skyplay` module owns things to do in Skylands for their own sake. Its numbers are
in the strict `skyplay.json` and its messages in `copy/skyplay.yml`.

- **Sky fishing:** a hook that has dropped `depth` blocks below its angler over open
  void hangs there, hooked to an invisible float, and something bites after a while. Reeling in during the
  bite draws one entry of `catches` by weight. Luck of the Sea makes entries marked
  `treasure` likelier, and Lure and the Fishing skill shorten the wait. A catch is
  announced as an ordinary caught fish, so skills, quests and seasons count it.
  The Fishing skill's extra catch never copies an item the plugin made, except its fish.
  A hook above an island behaves as vanilla's does.

`tests/full/skylands/fishing.e2e.test.ts` tries it on a real server.

## NPCs and the town watch

The NPC module reads strict content from `server/owned/plugins/TheStorm/npcs/`
and combat settings from `npcs.yml`. Spawn Town has 59 NPCs. Each stands at a
station matched to its trade or quest, at least five blocks from any other,
outside every player shop parcel, and only Anna greets players in the Welcome
Plaza. The captain stays at his post. Ten foot watches and three mounted
outriders follow different day and night patrols, with one-to-three-second
pauses at stops. When a leg stays blocked after replanning, the guard continues
with the next stop. Two boatmen sit in anchored boats on the harbor bay and the
central river. Pip spends the morning in the cabin off the north road, and
Rowan spends the afternoon in the old engineer's workshop. Townsfolk still
gather at Nat's Tavern in the evening. NPCs use plain white, camera-facing
nameplates.

NPC homes require clear space and safe ground, or a clear waterline for a boat.
If a home is blocked, the server logs its NPC ID and position and retries when
terrain permits. `/stormnpc reload` reports invalid homes and routine stops
before replacing the current catalog. An NPC whose route is blocked waits and
retries the walk from its current position. Active NPCs and mounts keep their
current chunks loaded when players leave the area.

Each NPC sets `mount` to `none`, `horse:<color>/<style>/<armor>`, or
`boat:<wood>`. A mounted NPC stands, never sleeps, and a boatman has no
schedule. The mount is a separate Citizens NPC that follows its rider's route.
Scripted horses wear their configured armor and travel without a saddle so
Citizens can steer them while the outrider is mounted.
Right-clicking it opens the rider's dialogue, and players cannot ride it or open
its inventory. Town protection lets an entity tagged `storm_scripted_npc` board
any horse or boat, because players never carry that tag. Horses take damage
like their riders and drop nothing; a rider whose horse falls goes on foot for
the rest of the day and remounts at the next dawn.

Every NPC wears its own signed skin, drawn in `scripts/npc-skins` and baked into
`npcs/skins.yml`; see [its README](scripts/npc-skins/README.md) to add or change
one. `npcs-presentation.yml` defines held items and pets. Watch swords and worker
tools use equipment slots without adding combat attributes or drops, and armor is
drawn into the skins instead of worn.
Nat's cat stays at the tavern. Rowan's dog follows him during the day and rests
near his home in the evening.

Shopkeeper dialogue buttons run `action:shops.<catalog>`, with dashes written
as underscores, and open that `ServerShops` catalog at the shopkeeper. If the
shopkeeper's body is gone, the button refuses instead.
`server/owned/plugins/TheStorm/npcs-ambience.yml` adds light ambient life:
profession particles shown within 16 blocks, flavor barks and two-line banter
within 12 blocks, and eight daily gifts. Barks, whole banter exchanges, and
spontaneous gift offers share a 60-second quiet window per player. The quiet
window begins after the reply in a banter exchange. Players can still use a
gift's dialogue button (`action:npcs.gift.<name>`) at any time. Each gift drops
a small owned item once per player per world day, and the intended player can
pick up their gift in protected Spawn Town.

`npcs-professions.yml` is loaded at startup and lists the exact checked work
sites. During their shifts, Hale harvests wheat, Bryn fells a spruce, and Cole
mines coal when players are near. The work changes those blocks once per world
day and yields no collectible items, XP, quest progress, or shop stock. Exact
before and after block states are saved in the affected chunk. At the next
Minecraft dawn, or the next load of an overdue chunk, the plugin restores
matching blocks. It retries occupied cells when they clear and preserves
unexpected edits.

Disabling `the-storm-npc-professions-enabled` in `minecraft/tsmc` stops new
work and starts restoring eligible cells immediately. Check the work sites
after their chunks load and resolve any logged conflicts before removing the
plugin version that reads their recovery records.

All NPCs can take damage and die, including from projectiles, damaging spells,
and the environment. Non-damaging spells cannot freeze, push, trap, or otherwise
impair NPCs because those effects produce no attributed attack for the Watch to
respond to. Civilians flee nearby hostile mobs and actual attackers; guards
fight them. Peaceful mobs are left alone. Detection uses each NPC's current
position, including loaded areas without nearby players. The nearest available
guard within 48 blocks responds to each attacker and pursues up to 64 blocks
from the incident. After the threat passes, responders and civilians return
to the station for their current schedule, even when players leave the area.

A player's first two damaging hits on each NPC in a game day receive private
warnings from a shuffled bank of 24 phrases. The third hit calls the guards.
A lethal hit calls them immediately. Wanted players receive no fresh allowance
on another NPC; guards remember them until that world's next dawn. Warnings,
wanted status, and deaths persist asynchronously in SQLite across reconnects
and restarts. NPC startup waits for that state before reconciling entities.

Dead NPCs return at home with full health at the next dawn and give no drops or
XP. Dialogue, training, and quest interactions are unavailable while an NPC is
dead or reacting to danger. `/npc list` reports deaths awaiting dawn. Reloading
content does not reset deaths or grant fresh warnings.

NPC content sets `activeWhen` to `always` or `season:<event>`. The existing NPC
world update reconciles which bodies and quest markers should be visible.

## Quest content

The `quests` module reads authored quests, board templates, regions, factions,
and hooks from `server/owned/plugins/TheStorm/quests/`. Its runtime settings are
in `server/owned/plugins/TheStorm/quests.yml`. Content is validated against the
loaded Minecraft registries and NPC directory when the module starts; invalid
content stops startup with file and field errors. The objective, condition, and
action syntax is defined by `quests/domain/content/Dsl.java`.

The `season <event>` condition controls when a quest is playable. State stays
saved outside its season, and offers, objectives and hand-ins resume with the
event. The `title <id>` action permanently grants a title declared in
`titles.yml`. The titles module validates these IDs through the quest hook.
When titles is disabled, quests still award the corresponding LuckPerms node.

`server/owned/plugins/TheStorm/collections.yml` defines 20 regional field notes.
The first eligible item pickup in the main world reveals each matching note,
saves its discovery time with quest state, and shows it in `/quests`.
The journal also lists the ten most recently completed authored quests with
their stored completion dates and summaries. Old completed quests remain in
SQLite even when they are outside that visible list.

Quest offers, commands, and progress are restricted to the configured main
world (`world`). Regions must resolve to that world's registry key. Board
draws keep a snapshot of their objective and reward data in SQLite so edits to
templates do not change quests already assigned to players. Shipped content
counts and references are checked when the quest module is built. Regional
chapters in `quests/regions/` cover Spawn, Sewers, Library, Caravan Road,
the main-world Wilds fringe, South Mines, the old Harbour, and Frost Falls.
The old sewer, water study, and caravan drafts inform their chapters. Enabled daily and
weekly slots require a template pool at module startup, and reward arithmetic
is checked before a board can be drawn. Boards turn over on player join or the
first quest interaction or journal view after the calendar boundary; the
recurring quest tick only rechecks objective progress.
Board and NPC offers use the same eligibility checks: prerequisites and repeat
cooldowns are evaluated against player state before an offer appears. NPC
dialogue gives story and track quests priority, then rotates offers of equal
priority in a stable order for each player and local day. Hand-ins and active
choices remain ahead of new offers.

Quest dialogue text may reference an Ink knot as `ink:<script>#<knot>`. Scripts
live under `quests/dialogue/` and compile at module enable; invalid scripts or
references stop startup. Ink currently renders text inside the existing NPC
dialogue graph. `quest_active(id)`, `quest_completed(id)`,
`quest_can_accept(id)`, `quest_variable(name)`, `quest_reputation(faction)`, and
`quest_points()` are read-only external functions over the current player's
main-world quest state. Quest buttons still invoke the quest engine's guarded
accept, hand-in, and choice actions. Ink snippets must end without Ink choices;
the authored quest statechart owns those buttons and their side effects.
Variable, reputation, and point values are exposed as decimal strings so
their full 64-bit values can be displayed; Ink scripts should not use them in
numeric expressions.
Scripts cannot use `INCLUDE`, so all source is auditable in one file.
Board template accept, decline and finish text can use Ink references. Board
offers retain the board's `{amount}` and `{target}` interpolation and reject
Ink references at startup.

Quest state and pending world actions commit in one SQLite transaction. Item
hand-ins run from that outbox after the state write succeeds, so a failed write
cannot remove items. Actions run in order while the player is in the main
world. Before an action touches Paper, its row moves to `IN_DOUBT`; the row is
removed only after the action reports success. A crash or ambiguous failure
leaves that row for staff to inspect, and later actions pause behind it.
Quest progression, completion reads, and the journal wait while an item hand-in
is outstanding, so the saved completion cannot unlock follow-up work early.
Crystal transfers use the outbox ID as the economy ledger's idempotency key;
these can resume safely after a crash. Paper inventory, teleports, spawns, and
custom hooks still need operator reconciliation after an ambiguous attempt.

Use `/quests admin effects <player-uuid>` to inspect the queue. For an
`IN_DOUBT` effect, inspect the player's inventory, crystal ledger, permissions,
or world state as appropriate. Use `/quests admin effect complete
<player-uuid> <effect-uuid>` only when the action took effect; use `/quests admin
effect retry <player-uuid> <effect-uuid>` only when it did not. Both commands
require `thestorm.quests.admin`. An item hand-in can remain pending if the
player leaves the main world or no longer has the items. Do not retry an
ambiguous action without checking its effect first.
Towns protection loads persisted claims before registering listeners. If a town
save fails, it reloads persisted state before accepting another change. If that
reload also fails, the server shuts down because its in-memory protection state
may no longer reflect stored claims. A denied join or respawn relocates only to
an already loaded, permitted location; when none exists, the player is
disconnected rather than triggering terrain generation in the arrival event.

The world module requires every world in `server/owned/plugins/TheStorm/world.yml`
to be provisioned and loaded before TheStorm enables. A missing world stops the
server rather than generating terrain during plugin startup. Operators provision
the Multiverse worlds `frontier` (normal), `map2` (the restored Main Map 2),
`wilds` (large biomes) and `peaks` (amplified); the `skylands` module creates
`skylands` itself before any module that names it enables. The plugin checks the loaded name and NORMAL environment; Paper does
not expose reliable preset metadata for an existing world, so preset acceptance
remains an operator check. Multiverse remains a required startup dependency. Borders are declared in the same typed file: a
`square` border is the native border, and a `circle` keeps the native square at
the same diameter while the world module stops players at the disc. Within 48
blocks of a circle, each player is sent a vanilla border of their own whose
corner sits on the circle, so they see the vanilla wall and their client stops
them there; the server also refuses any move, ridden vehicle step or teleport
past the disc. Reaching the edge never teleports anyone. When BlueMap
is installed, the world module draws each border as a toggleable "World border"
marker on each LiveMap view of that world and redraws it whenever BlueMap starts.
The first listed world, `frontier`, is the default random-teleport landing.
`/worlds` and the main-spawn hub (`travel.yml`) reach every survival world.

The survival overworlds share one Nether. A completed player trip into the
Nether links the arrival portal to the source survival world. Each Nether
portal keeps its own links across restarts. If a portal links to several
worlds, a player or their pearl follows the player's preferred world when it
is linked. Items and mobs prefer the original overworld when it is linked.
The first linked world in configuration order is used when the preferred
world has no link at that portal.

A player's preferred world is the survival world they entered from by portal
or ender pearl. After a command, Stargate or arena trip, it is the world they
spent the most time in recently, or the first listed world if they have no
history. The world module samples that time each minute outside arena fights.
Older time counts half after ten more hours of play. An unlinked portal uses
the player's preference or vanilla routing for other travellers. Use
`/worlds` to return directly to the desired survival world if needed.

A Nether portal exit searches for or creates a portal in the return world using
Paper's normal coordinate scaling, so travelling across the Nether still moves
the exit. An ender pearl thrown through a portal follows its thrower's route.
The End is shared too, but keeps its vanilla exit: a player without a bed
arrives at the main world's spawn point, where `/home` and `/rtp` are free.

Towns separates land rights from container rights. Claims control building,
while a lock controls opening a lockable container on claimed land. New
containers lock for their placer and open for their friends by default. Outside
personal homes new ordinary locks also bind to the current town or camp. Group
access requires matching settlement IDs and current membership. Leaving, being
removed, moving town or releasing a claim never transfers ownership. A town's
shared-equipment rule may separately enable moving new doors or storage.
Moving requires both building and lock permission. Staff regions keep their
own rules.

`/lock menu` reviews access to an ordinary lock. Named invitations grant open,
open and move, or open and edit access. Group access and named deadlines are
checked at use. `/lock all` previews one selection of eligible owner locks and
saves the selection in one transaction. Undo checks for intervening edits.
`/cpersist` copies a chosen template onto new placements until switched off.

Items move between locks by hopper, dropper, crafter, golem or cart when every
locked end has one owner, or every locked end is shared with the one town its
owners belong to, and every unlocked end was placed by one of those owners. A
hopper or chest minecart records the player who put it down in its persistent
data, so it counts as that player's placed block. A locked dropper, dispenser
or crafter can run implicitly only when the lock covers its switch users,
including the default home and camp friend audience. Only me locks, public
switches and unproven access require explicit `/lock redstone on`. When a
lock rule refuses a move, the console logs a `lock-move`
line and each online owner or placer of an end is told why, once per site
every ten minutes. Doors, trapdoors and fence gates that cannot be locked stay
placed, unlocked (`lock-skip`); a trapdoor is never treated as the other half of
a door.

Items dropped on a town's claim are anyone's to pick up. A claim's
`private-pickup` flag keeps them for its members, players trusted on the
chunk, and (with `friends` on) friends; anyone else is told whose items they
are, and the denial is logged as `pickup-denied`. Someone else's death drops
and NPC gifts kept for someone else stay the land's on every claim, as do items
on admin regions and plots. Allays, foxes and other mobs pick up for whoever
controls them under the same rule. Other modules use the towns
`Protection` port so their container interactions follow the same rules.
The `TownMembership` service answers current membership by player and town ID
for features that restrict access to a town's members.
The towns `TownRead` port exposes an alphabetical, bounded directory of town
names with member and claim counts plus the total town count. Consumers call
it on Paper's main thread because it snapshots the loaded towns state; it
does not expose town membership identities or treasury data.
The towns `HeritageRead` port answers, for one player, the towns they own now
and the historical towns still in staff custody whose `heritage.yml` site
lists them among its proven `editors`. It reads the same loaded state and the
catalog, with no database work, so callers also use it on the main thread.

A historical town in staff custody has no mayor. `/town info` tells players who
built there before 2026 to open a `/ticket`; staff verify the claim and assign
the town ([Reclaim a historical town](../docs/wiki/src/content/docs/how-to/reclaim-a-historical-town.md)):

| Command                              | Permission             | Effect                                                                                                                                                         |
| ------------------------------------ | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/town admin assign <town> <player>` | `thestorm.towns.admin` | Checks that the town is in historical custody and the player has no town or camp, then asks for confirmation. RCON misses replies sent after a lookup or save. |
| `/town admin confirm`                | `thestorm.towns.admin` | Within 30 seconds, rechecks and makes the player the mayor and only member. An online player is told.                                                          |

Staff can also adjust one holding or write to a player as the server. These
commands work from the console and for offline players, and each writes a log
line naming who ran it (`town-bonus-set`, `camp-extended`, `staff-letter-sent`):

| Command                                   | Permission             | Effect                                                                                                                   |
| ----------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `/town admin bonus <town\|camp> <chunks>` | `thestorm.towns.admin` | Sets extra chunks on top of the usual limit, up to 1,000. 0 removes them. A camp keeps its bonus when it becomes a town. |
| `/camp admin extend <camp> <days>`        | `thestorm.towns.admin` | Moves the time the camp lapses 1 to 365 days later.                                                                      |
| `/camp admin info <camp>`                 | `thestorm.towns.admin` | Shows the camp's members, chunk limit, last visit and when it lapses.                                                    |
| `/mail staff <player> <text>`             | `thestorm.chat.staff`  | Sends a letter from The Storm. The player does not see who wrote it and cannot reply.                                    |

Shared server land stays in `towns` protection, with required `SAFE`, `ARENA`
and `PRESERVE` region profiles. Every loaded world's spawn gets a full-height
safe region from its actual spawn position, except the End: its spawn is the dragon
island, and vanilla rebuilds the arrival platform. Doors and switches work there, but
containers and beds do not. At Spawn that includes beds inside a shop its owner rents. Repository-owned regions in `towns.yml` cover the larger main spawn
and arenas. Safe regions deny all player damage, harmful potions, hostile spawns,
fire and griefing without blocking the arena's declared gameplay allowances.

`parcels.yml` declares exact block bounds, corroborated UUID owners and survey
provenance. Holdings are separate from Town membership, Governor limits and
treasuries. Empty owners preserve imported builds in staff custody. Permanent
historical shops remain rent-free. Parcel owners may edit only their holding;
the surrounding spawn's safety rules still apply. Visitors can open ordinary doors
in Spawn. Inside shops, active owners and co-owners control doors, workstations,
switches and stock. Customers can trade at registered shop signs and ride public
lifts. Spawn NPCs, rental commands and travel remain available. LiveMap shows exact
parcel outlines and `/plot list` shows bounds, custody, provenance and lease terms.

New rental shops use prepaid seven-day leases and a seven-day withdrawal-only
grace period. Renewal is manual; no recurring debit exists. A durable payment
intention and the economy's `transferOnce` ledger key recover uncertain charges.
The managed `the-storm-shop-rentals-enabled` flag controls new admissions only.
Renewals, expiry enforcement, mail and journal recovery continue independently.
Each rental needs an air-only baseline above a server-owned solid foundation.
The 18 shop avenue rentals stand where the 2015 Spawn shops did. Those builds are
preserved on staff-held plots in the Creative world.

After grace, the world snapshot, native inventory stock, decorative entities,
container locks and sign-shop definitions commit before any reset. WorldEdit
7.4.5 is a required server dependency; finite main-thread batches capture,
restore and verify blocks while detached archive encoding runs off-thread.
Unfinished work remains protected and resumes from its database checkpoint.
The `mail` module exposes the public `Mail` port and `/mail`, delivering native
item stacks with a player-data receipt before acknowledging their durable batch.
Mail does not expire and never drops excess items when inventory space is short.
External plugin integrations obtain published module ports through
`TheStormPlugin.service(Class<T>)`; disabled or unordered providers fail loudly.

An eviction message offers one exclusive choice: building materials plus stock,
or an owner-bound packed chest. Right-clicking previews an empty destination,
then `/plot confirm` rechecks permissions, Shopkeeper capacity and lock limits.
The server reserves the whole volume and journals its preimage before writes.
Stock, locks and shops retain their identities; old tokens cannot place twice.
`/plot reissue <recoveryId>` replaces a lost token through mail. Staff may resume
or roll back an unfinished placement. The Temporal reconciliation schedule uses
the isolated Storm Activity queue (legacy name `mining-reset`) and skips
sleeping servers without waking them. Its RCON protocol is validated against
the shared JSON contract.

Town deletion commits a pending treasury payout in the same transaction as
removing the town and its claims. The treasury then pays the former owner with a
stable economy transfer key. If the server stops between these steps, towns
replays pending payouts on the next module start; a failed payout remains
recorded and is logged for recovery. Treasury deposits and withdrawals hold the
town busy until their transfers finish, so deletion cannot race a balance change.

### Empty-server arrivals

When the first human joins an empty server, every loaded overworld immediately
becomes a clear morning (1000 ticks). Later joins do not reset time or weather,
and Citizens bodies do not count as human presence.

### Main-world arrival barks

`world.yml` ships `ambient.enabled` false, so arriving at the windmill does
not produce a bark. The configured center stays the block position of
the repo-owned Essentials gameplay spawn in `world` (`68, 69, 66`),
independently of the Bukkit world spawn. When enabled, a player arriving
within the configured radius and height of that center hears one rumor
line, grounded in current weather and a rotating archival fact from the
recovered Storm history. Join, world entry, and movement into the spawn area
can trigger it, at most once per Pacific date per player. The last-heard date
persists on the player. This is new authored behavior inspired by the old
windmill and Storm history, not a recovered NPC script. It has no recurring
task or server-wide broadcast.

### Windmill trader visit

The world module's `world.yml` `merchant.enabled` setting ships as `true`,
with a measured anchor at `(65,69,66)` outside the existing windmill. The
block below must be solid, with two air blocks above it. The listener refuses
an unsafe or unloaded anchor; it never chooses another position.
The independent managed `the-storm-merchant-enabled` flag must evaluate true
for the arriving player. The beta inventory enables it; production stays gated
until live acceptance. Flag evaluation errors or
missing bootstrap settings keep visits off.

On the first join, world entry, teleport, respawn, or block movement within `arrivalRadius` of
the anchor on a Pacific date, one named Wandering Trader appears in `world`.
The visit is recorded on the world and cannot be repeated that date, even if
the trader is removed. Paper's native trader despawn delay is set to
`visitMinutes`; no plugin timer or scheduled job runs. The trader has two
finite item barters each date, rotated deterministically among bread for
wheat, torches for coal, and a lantern for iron ingots. It does not transact
crystals, connect to player shops, travel to towns, or offer escort or robbery
quests. The windmill and NPC shops are historical facts; this visit, its
stock, and its timing are new authored behavior, not recovered mechanics.

For live acceptance, first verify the measured anchor and open the feature
through GitOps and target the managed flag. With a player in `world`, verify the spawn, trade offers,
same-day limit, natural despawn, and next-day rotation. Roll back by setting
`merchant.enabled` to `false`; a trader already spawned can remain until its
native despawn.

### Player inventory ownership

`SealedWorlds.sessions()` coordinates creative visits, arena (including duels)
and RWF (including spectators). Check ownership on the main thread at capture
time, even after an earlier admission check. A player may still be in the
survival world while another mode is saving their inventory. Each mode exposes
its own pending, active and restoring states to `PlayerSessions`. Arena and
RWF keep ownership through confirmation of the restored inventory.

The SQLite table `storm_snapshot_owner` reserves one survival body per player
across all three modules. Reserve it in the same transaction as the original
inventory and release it with the verified restore. The player stays frozen
with their belongings intact until capture commits. New captures have a
unique session ID that survives timestamp rounding. Historic records still
use their original proof format. A conflict between old rows blocks automatic
replay for that account. Preserve both rows for investigation.

Disconnecting ends a creative visit. The next login restores the player's
survival body, including their ender chest. Game exits restore the original
world, coordinates and facing. If the original location is unsafe or access
changed, Essentials searches for a safe permitted position nearby, then
checks survival spawn. A displaced player's original position remains in
`thestorm:displaced_origin`. Temporary travel and deaths do not create a
survival `/back` entry. Staff game mode commands retain their separate
administrative behavior outside games and recovery.

Register in-flight transfers with `PlayerSessions.registerOperation` and
revalidate the session revision before applying delayed actions. Register
deferred survival deliveries with `onReturn`. Use `DeliveryProof` to verify
an inventory receipt before acknowledging the matching database obligation.

Register new synthetic item identities in `core.item.CustomItems` and test both
the permitted action and a refused vanilla use. Material checks for costs,
objectives and recipes must exclude custom stacks. Equipment retains its
intended combat behavior. Tokens such as spell foci cannot attack, mine or
place blocks. Bound foci stay in the player's inventory through manual drops,
container transfers, and ordinary deaths. Players can retrieve foci already
stored in containers. Shared chest menus bind actions to the viewer and accept
one queued action at a time.

Arena and rwf restores keep the database snapshot until saved player data
proves the restore. Core's `SnapshotKeeper` applies the snapshot and its
persistent-data marker, then saves the player in the same tick. Paper writes
`<level>/players/data/<uuid>.dat` (or the pre-26 `playerdata/`) to a temporary
file and swaps it in, so the marker and the belongings land together. The file
is read back on the compute pool. The row is marked restored only when the
fully read file holds that snapshot's restore marker.

For a private integrity report, run the following on a consistent offline
backup from the package directory. Keep the output private because it
contains account identifiers. Review the evidence against staff actions and
ledger history before proposing repairs. The tool never changes accounts.

```bash
uv run --locked --script tools/integrity/audit.py /path/to/backup.db --players /path/to/players/data
```

A join asked for meanwhile is told the belongings are still being saved and
goes ahead by itself once they are. Failed read-backs retry after 1, 2, 4 and
8 seconds; after that the restore is stalled and the player is asked to
reconnect, as is every restore when the server's player-data folder cannot be
found. A later login carrying the marker proves a stalled restore. One
player-file write per restore runs on the server tick, as Paper's own saves
do; the read-back never does.

### Spawn PvP district

From `/spawn`, follow the stone road south from the windmill across the
lantern bridge to the trophy plaza. Take the west path to The Pit, climb
the eastern stairs to Copper Gulch or follow the winding southern road to
Fort Ember. Each gate has stairs to a spectator overlook.

Open `/duel` from anywhere to see available courts and
public lobbies. Each court hosts one independent 1v1 or 2v2 match.
Choose a court, teams and access, equipment, then rules. Review the setup
before hosting. You can save it as a personal match preset and reuse it later.

| Court        | Fighting floor | Center in `world` | Command name   |
| ------------ | -------------- | ----------------- | -------------- |
| The Pit      | 17 × 15        | `-3 66 182`       | `the-pit`      |
| Copper Gulch | 31 × 23        | `87 77 182`       | `copper-gulch` |
| Fort Ember   | 45 × 35        | `40 71 246`       | `fort-ember`   |

Use `/duel host 1v1 fair the-pit` for a public duel or
`/duel host 2v2 byo private random` and `/duel invite <player>` to play with
friends on a random free court. The host starts on Red. Guests can click
the invitation or run `/duel join blue the-pit`. Only public lobbies appear
in announcements. Outside a match, omitting the court from the host, join
or status command selects Copper Gulch.

`/duel status` shows the teams and rules. The host can change any setting with
`/duel set <setting> <value>` or click its icon in the menu. Everyone, including
the host, must use `/duel ready` once both teams fill. Use `/duel unready` to
withdraw a check. A roster or rule change clears all checks. A lobby expires
after five minutes.

| Setting                      | Choices                                                  | Default                                     |
| ---------------------------- | -------------------------------------------------------- | ------------------------------------------- |
| `size`, `gear`, `visibility` | `1v1` or `2v2`, `fair` or `byo`, `public` or `private`   | Chosen at creation, public unless specified |
| `wins`, `lives`              | 1–3 round wins, 1–5 lives per player per round           | 1 each                                      |
| `minutes`, `respawn`         | 1–10 minutes per round, 0–10 seconds to respawn          | 5 minutes, 3 seconds                        |
| `kit`                        | One of ten Fair presets shown in the lobby               | Sword                                       |
| `friendlyfire`, `regen`      | Team damage and natural regeneration, each `on` or `off` | Off, on                                     |
| `skills`, `spells`           | Independent `on` or `off` switches in BYO                | Both on in BYO, locked off in Fair          |

**Fair** starts with Sword, an iron sword, iron armor, and eight steaks.
The host can select another preset with `/duel set kit <kit>`. Open the Fair
Kits menu to preview the equipment and quantities for any preset. Both teams
receive the same kit. **BYO** copies inventory, armor and offhand, including
enchantments, spell items and reagents. Players can use potions, pearls, wind
charges and experience bottles within their match. Experience bottles can
repair their temporary Mending gear. Players can rearrange their equipment
during the countdown and fight. The combat skills are Swords, Axes, Archery and
Unarmed. Duel spells are Spark, Cripple, Force Push, Thunderclap, Chain
Lightning, Drain Life, Shatter, Cleanse, Rally and Lifebloom. The court
blocks summons, persistent spell effects and changes to the world.

**Custom** gives both teams the same equipment. Start with the virtual editor,
copy a Fair kit or import your inventory. The editor rebuilds supported combat
items from their type, quantity, vanilla enchantments and potion choice.
Check the preview before saving. Custom kits are personal and can be reused
independently of a match preset. Skills and spells are available only in BYO.

Use `/duel spectate` or the Watch button for an active match. If only one
match is visible, the command joins it directly. Use `/duel spectate <arena>`
or `/duel spectate <fighter>` to pick a match. Click Leave or use
`/duel leave` to return to your starting point. Invite
a player before they can watch a private match. Spectators can fly within
that court and return to their original location when they leave or the
match ends. Mob Arena also confines viewers to its own arena and restores
their original location.

A five-second countdown precedes each round. Each life starts with a fresh
kit. Eliminated players can fly within the court until the next round. The last
team with lives wins the round. Timeouts award no point and three consecutive
draws end the match. Disconnecting or using `/duel leave` forfeits the
player's remaining participation. A teammate can keep playing.

Open `/duel stats [player]` for a player's record, `/duel history` for your
matches, `/duel compare <player>` for head-to-head results and `/duel top` for
public wins. Private results are visible only to participants. Public starts
and final results appear in the Discord feed. Storm Stats shows public
scoreboards, rounds, combat events and hit locations under Games → Duels.
Detailed timelines keep the first 4,000 events. Totals cover the full match.

Spawn's heritage protection covers the district. Each court also has a
Towns arena region. Only active fighters on the same floor can damage one
another under the agreed rules. The road, plaza and stands remain safe.
Survival PvP preferences stay unchanged. The server checks the center,
team pads, viewing positions and court occupancy before entry.

The two frozen builds in `server/owned/plugins/TheStorm/arena/` meet at
the bridge. The minimum corners in `world` are `32 59 68` for
`spawn-approach.schem` and `-19 58 129` for `spawn-duels.schem`. They include
the captured terrain. Check for site changes before placement. Loading the
plugin does not paste either build.

Both schematics contain year-round terrain. Winter Vigil adds roof snow,
snowbanks and river ice through the `spawn-winter-snow` overlay from December 21
through January 24. During the event, apply the overlay's block edits to both
schematics before placement. Chunks already marked active will skip those
edits when the buildings appear. Append new biome columns in the overlay
to preserve the order of each chunk's saved biomes.

Entry freezes player actions until every original inventory is saved. The
arena tags temporary gear and blocks drops, pickups and container transfers.
Each exit restores the player's original location, gear, durability and
experience through the same saved-player-data checks as the other arenas.
After a crash the next login recovers the snapshot.

### Colosseum

`/arena join colosseum` keeps the original finite 72-wave format: pick a class,
start with a kit, fight waves and bosses, and scavenge all sixteen shared caches. Every cache receives
one weighted loot stack at the start and at each five-wave resupply checkpoint.
Classes start with stone tools, leather armor and reduced enchantments while
keeping their spells, consumables and companion identities. Wave 6 raises gear
to the intermediate tier, wave 16 grants the authored class equipment, and wave
31 improves offensive/protection enchantments. Specialist weapons that have no
stone or iron counterpart retain their material.

Every five **cleared** waves, caches receive another loot roll without clearing
unclaimed items. Kits are repaired and consumables refilled at that checkpoint;
after a boss, the following upgrade wave delivers the kit refill. Looted gear
is repaired and preserved rather than replaced by class upgrades. Equipment can
wear out between checkpoints. Full caches and inventories keep their contents;
supplies that do not fit are not dropped into the world.

Hostiles acquire fighters across the arena and explicitly start navigation.
Cross-map path requests beyond sixteen blocks use a 1.2 movement multiplier;
close-range native combat goals still control attacking and strafing.
Stalled mobs retry after five seconds; after twenty seconds without progress,
they return to a floor entrance. Mobs already in combat keep their native attack
behavior. Boss waves require a clear and cannot time out into the next wave.

Boss spells are announced and mark a fixed danger circle two seconds before
resolving, with simultaneous spells queued rather than stacked. At 40% health,
bosses enter an enraged phase with faster spells and stronger damaging casts.
Party size is captured at the start of each encounter: boss health gains 80%
per extra fighter (capped at 1,024), summoned reinforcements scale with the
party, and Heartwood's objective requires more hits. Difficulty tiers and wave
damage scaling still apply. Food and healing consumables remain available.

### Settlement survival

The Colosseum retains its finite 72-wave game. Settlement is a separate,
endless, one-to-four-player crafting survival game. Its fourteen connected
districts form a coastal fortress town on three terraces at Y72, Y88, and Y104,
inside a 160 × 160 protected footprint in its own void world, `settlement`.
The region is X−80–79, Y62–142, Z−80–79; its lobby is at −65.5,73,−67.5.
Broad rising streets connect
the harbor and market to a central cathedral, then the upper barracks and ramparts.
The cathedral is an early eight-emerald unlock, with a large nave, walkable galleries,
stained glass, and a separately gated crypt. Three banks serve the three levels.
A separate staging dock holds the lobby; an
offshore forge is reached by plane. Permanent buildings are protected; purchased
routes, barricades, charged traps, and personal gathering budgets reset each run.

| Command or interaction                          | Result                                                                    |
| ----------------------------------------------- | ------------------------------------------------------------------------- |
| `/arena join settlement`                        | Saves belongings and enters the separate staging dock                     |
| `/arena join settlement <round>`                | Creates a shared practice lobby; requires `thestorm.arena.debug` (OP)     |
| `/arena class fighter\|ranger\|medic`           | Selects an initial class                                                  |
| `/arena class engineer\|alchemist\|beastmaster` | Selects an unlocked class at 500, 1,500, or 3,000 persistent XP           |
| `/arena ready`                                  | Toggles readiness; all admitted participants start a ten-second countdown |
| `/survival ability`                             | Uses the class ability, with a 40-second cooldown                         |
| `/survival status`                              | Shows round, XP, emerald items, and opened districts                      |
| `/survival classes` / `/survival upgrades`      | Explains roles and unlocks / chooses an earned run upgrade                |
| Right-click the ninth-slot compass              | Uses the class ability; sneak-right-click opens upgrades                  |
| `/survival give <player> <material> <amount>`   | Donates run items to a nearby standing teammate                           |
| Right-click a resource node                     | Gathers from a personal, finite per-round budget                          |
| Right-click a station                           | Opens weapons, armor, and supplies tabs                                   |
| Right-click a bank terminal                     | Deposits team supplies or stores and withdraws private equipment          |
| Sneak-right-click a gathering node              | Opens harvest and team yield upgrades                                     |
| Lobby lectern / `/survival guide`               | Reads public rules without taking a book or exposing secrets              |
| Click a route sign twice within three seconds   | Confirms its displayed emerald price and opens a shared route             |
| Right-click a defense                           | Repairs a barricade or charges a trap with materials                      |
| Sneak within three blocks with line of sight    | Revives after five uninterrupted seconds, or four as Medic                |
| `/arena leave`                                  | Restores pre-run belongings                                               |

Fighter has an area knockback attack; Ranger supplies arrows and a speed burst;
Medic heals nearby teammates. Engineer repairs, Alchemist weakens the horde,
and Beastmaster recalls a companion wolf. Kills, assists, bosses, and completed
rounds award persistent XP through idempotent database credits. Currency and
gathered materials are physical items tagged to the current run.

Clearing rounds 4, 9 and 14 earns three choices per run. Choose one specialization first,
then Potency (+25% of the base effect, or two seconds of utility duration) or Tempo
(six seconds off the 40-second recharge). Choices survive downing and reset when the run ends.
Persistent XP still unlocks Engineer at 500, Alchemist at 1,500 and Beastmaster at 3,000.
A compact sidebar shows the round, teammates' carried emeralds, and the shared bank balance.
Lobby rows show readiness. Class details and upgrade progress remain in the optional menus.
Joining, changing class, leaving, or becoming unready cancels a countdown. Public lobby,
start, boss-clear, and end announcements include clickable join or watch actions and go
through the shared [game announcements](#game-announcements), so they reach only players the
survival rollout admits, follow `/toggle-games`, and go out at most once per kind per
minute. Practice runs do not generate public invitations.
The compass stays in its reserved slot. WorldEdit compass navigation permissions are
temporarily denied inside every protected arena footprint, including for operators;
leaving the footprint restores the previous permission state.

| Class       | Passive                              | Specialization abilities                                                         |
| ----------- | ------------------------------------ | -------------------------------------------------------------------------------- |
| Fighter     | 10% less ordinary enemy melee damage | Guardian: temporary absorption; Vanguard: damaging sweep                         |
| Ranger      | 10% more projectile damage           | Marksman: three strengthened shots; Piercer: three piercing arrows               |
| Medic       | Four-second revive channels          | Field Surgeon: team healing; Rescuer: revive one nearby downed ally              |
| Engineer    | Barricade repairs cost two planks    | Fortifier: repairs and team absorption; Sapper: shock trap                       |
| Alchemist   | Class debuffs last 20% longer        | Cryomancer: slowing field; Plague Brewer: weakness and credited damage over time |
| Beastmaster | Wolves deal 20% more damage          | Packleader: two wolves; Warden: one wolf and temporary absorption                |

A downed player has 30 seconds before becoming a spectator. Bleedouts return
next round with a weaker kit that retains the selected class's signature tools.
Glowing players and floating labels show the bleedout timer and revive instructions;
both players see channel progress. Damage, attacks, other interactions, releasing
sneak, losing sight or leaving range interrupt the channel. Revives restore eight
HP and grant two seconds of damage protection. Solo players get one free self-revive per run; losing
every standing player ends the run. Monsters pursue players across the map,
including riders and size-two hostile cubes, with bounded spawning and stuck-mob
recovery. Native offspring are suppressed; authored adds use the encounter queue.
Mounted enemies count as one encounter unit, and orphan mounts are removed.
A round bar shows the total remaining enemies separately from boss health; lobby,
countdown, and resupply phases show the relevant next action or time. Crossing
bounds returns the player to the nearest accessible collision-free, hazard-free
anchor, avoiding enemies and marked casts when possible, without healing.

The first three rounds introduce the horde gradually. A solo opening has nine
adult, unarmed zombies with 5.2 HP and 0.6 HP native attack damage, arriving in
batches of up to three per second with at most nine alive. Rounds two and three
add husks, with 12/15 enemies, 6.5/7.8 HP, and 0.9/1.2 HP attack damage. Baby zombies and
special enemy types arrive from round six onward. Opening zombies cannot summon
Hard-difficulty reinforcements beyond the planned wave.
Every starting class receives a wooden sword and full leather armor set; returning after a
bleedout retains the weaker chestplate-only kit and class tools. Round four has
18 enemies with 18 active solo; round five keeps four supports, at most two active,
and the first boss. Rounds six and seven have 24 and 27 enemies with matching solo caps.
Ordinary counts are 1.5× the original party budget, rounded upward. Active pressure is
`min(48, 9 + 3 × (round − 1) + 2 × extra players)`, bounded by 64 physical entities
including mounts and companions. Ordinary health and damage are 65% and 60% of
their original values. Boss phase adds keep their original full bounties.
Cumulative ordinary-wave kill rewards preserve the original round income
for each eligible contributor; boss and round-clear rewards retain their amounts. Special
mobs spend 10–25% of the wave budget; ranged mobs begin at round six, have a
wind-up, at least three seconds between shots and limited concurrent slots.
Early ranged hits are capped at 2.4 raw HP and cannot inflict poison or slowness.
When one or two logical enemies remain, counting queued units, living enemies glow.

Standing survivors recover half a heart every five seconds after eight seconds
without damage, up to one-third of their current maximum health. Passive
recovery works during combat and resupply, without consuming food or applying
a potion effect. Food regeneration, potions, and class healing can heal above
that ceiling. Downed players and spectators do not receive passive recovery.

Every fifth round has a phased boss with three-second marked casts, line-of-sight
checks and recovery windows. Native boss attacks are replaced by controlled basics and authored spells. Basics have
a two-second recharge, deal 2–6 raw HP as rounds advance, and pause during casts and recovery.
Gale and Hex bosses attack at range; physical bosses need melee reach. Countdown bars,
channel particles, imminent warnings, marked ground, impact bursts, and accepted-hit
cues distinguish each stage. Secondary spell effects require accepted damage. Locked
cast origin, target, height and terrain checks govern both markings and hits.
Boss health is `(100 + 20 × round) × (1 + 0.65 × extra players)`, capped at 1,000;
round five applies a 15% health reduction: 170/280.5/391/501.5 HP for one through four players.
Its basic and spell damage is reduced by 15%; later bosses retain their original scaling.
Party size increases health and support
pressure without multiplying damage per hit. Later bosses add enemies once
at phase thresholds through the normal spawn budget.
Each boss rotates three attacks, including directional lanes, rings with safe
centers, and separate impact areas. Damage stops at 66% and 33% health until
the preceding phase resolves a cast; the final phase must also resolve a cast
before lethal damage. Interrupting a cast counts as resolving it. Boss spell
damage caps at 14 HP in late rounds, and cover blocks spells.
The Evoker's glowing ritual node interrupts casts; the Creaking's node opens
a damage window after three interactions. The Ravager breaks nearby barricades
after a charge. Special encounters use illager, trial, mounted, pale, and Nether
rosters as their required districts become available.

Market wheat nodes give nine wheat per harvest, twice per player per round;
the food counter sells three bread for two emeralds. Shared routes cost wharf 8,
quarry 10, church 8, cloister 8, infirmary 10, foundry 14, gardens 10,
barracks 12, ramparts 16, bluff 12, crypt 14 and airstrip 16 emeralds.
Click the same sign twice, 200 milliseconds to three seconds apart, to confirm.

The harbor occupies Y 73, the cathedral and middle town rise to Y 89,
and the upper town and airstrip reach Y 105. Church Crypt descends to Y 77.
Authored stairs connect the terraces; route gates control district access.
Machines use barrels, vertical shrine stacks, a copper generator with a lodestone above,
and a Runeforge. Both blocks of a shrine or generator are clickable. Two permanent
holograms identify the generator and active cache; pickup, downed and reveal labels
are temporary. Nearby gathering, station and machine particles update every 250 ms
within twelve blocks, capped at 128 ambient particles per survivor per second.
Depleted and unpowered fixtures have subdued cues; boss markings have a separate budget.
A look-at prompt identifies the current interaction. Powered shrines play their native
music disc quietly in the RECORDS category: Relic, Otherside, Pigstep, or Creator Music Box.
Only the nearest shrine plays within twelve blocks; leaving, downing or losing power stops it.
Blocked route prompts name the prerequisite districts. Shrine prompts and purchase
menu lore describe the boon before payment. Advanced tips and fixture glints appear
when the relevant district and power are available; the handbook stays accessible.

Fourteen gathering nodes cover twelve materials: wood, stone, wheat, iron, flint,
redstone, bone, glowstone, copper, string, nether wart, and blaze powder. Wood
and wheat each have two nodes; duplicates share two harvests per player per round.
Opening foundry permits an eight-emerald upgrade to 1.5× yield, and opening crypt
permits a sixteen-emerald upgrade to 2×. Upgrades affect everyone and reset per run.

The starting district and two later workshops have bank terminals. Materials and
emeralds use a shared run-local ledger; exact gear stacks use a private 54-slot locker.
Station crafting, machines, boons, and route purchases spend carried supplies first,
then shared supplies. The complete price is checked before any withdrawal. Reserved
box payments track their sources and settle at most once. Bulk deposit transfers
only recognized fungible supplies; potions and equipment stay carried. Full-inventory material
rewards go to the shared bank; equipment bundles go to the private locker. A full
locker and inventory refuse equipment delivery without charging. Crafted armor
equips automatically and preserves the previous piece in the private locker.
Lockers preserve damage, enchantments, potion data, and run upgrade tags. Ability
compasses and written books cannot be deposited. Downs and bleedouts retain bank
contents; leaving discards that player's private locker while team deposits remain.
The whole bank resets at run end. Ordinary donations spend carried items only.

Curated recipes provide all four armor slots at leather, chainmail, iron, and diamond
tiers, plus axes, spears, bows, crossbows, tridents, and a mace. Food includes bread,
baked potatoes, stew, steak, and healing apples. Typed potion outputs provide healing,
regeneration, speed, strength, and fire resistance. Station menus also repair a held
weapon, shield, or equipped armor and offer compatible held-weapon enchantments.
Actual durability loss is tripled after native Unbreaking checks; cancelled damage
stays cancelled. Survivors carry at most four combat weapons, including thrown tridents;
shields, armor, ammunition, potions and the ability compass do not count.
Extra crafted gear goes to the private locker. Locker withdrawals and box claims offer
an explicit weapon swap, preserving the replaced weapon's metadata. Recipes use
at most three material kinds plus emeralds; their outputs use the same tagged item
and payment paths as box rewards.

Restore power at the foundry with four iron and four redstone. Shrines offer four
conditional rune boons. Purchase a boon once per run, equip at most two, and freely
swap previously purchased boons at their shrines. Select a replacement before paying.
Cooldowns survive swaps; boons suspend while downed and resume on revival.

| Boon       | Cost        | Effect                                                                                                                     |
| ---------- | ----------- | -------------------------------------------------------------------------------------------------------------------------- |
| Stoneward  | 24 emeralds | Blocking grants four absorption HP for four seconds; ten-second recharge                                                   |
| Galestride | 20 emeralds | Sprint eight blocks to arm a knockback hit and speed burst; eight-second recharge                                          |
| Emberweave | 32 emeralds | Alternate melee and ranged hits within four seconds for a bounded cinder burst; six-second recharge                        |
| Soulbond   | 16 emeralds | Healing or reviving shares two HP with a nearby ally, or gives two solo absorption HP for ten seconds; ten-second recharge |

Solo runs begin with one free Echo Totem revival charge. The infirmary sells replacements
for sixteen emeralds and four bone, with one outstanding charge and at most two purchases per run.
Food takes one second to consume; potions and milk take 0.8 seconds, preserving native effects.

Equipment has independent material, rarity, signature, identity and augmentation metadata.
Common crafted gear starts unenchanted. Enchant held Common gear to Uncommon for four glowstone
and four emeralds, then to Epic for eight glowstone, four redstone and twelve emeralds.
Enchantments remain compatible and within vanilla limits; stronger existing enchantments survive.
Weapons, armor and shields use the same system. Consumable supplies do not have rarity.

The powered runic cache costs sixteen emeralds: Common 25%, Uncommon 30%, Epic 25%,
Legendary 16%, Mythic 4%. Rarity controls enchantment strength; Legendary and Mythic rewards
have signatures. Cache animation lasts three seconds and reserves the exact revealed item
for its buyer for fifteen seconds. The revealed item lowers into the box as its
claim countdown expires. Normal expiry or buyer abandonment spends the roll cost;
technical run shutdown refunds outstanding reservations. Swaps do not extend the deadline.
Full-inventory equipment rewards use the private locker; full inventory and locker refuse
delivery without losing the purchase. After six claims the cache moves to another authored
site. Follow the magenta beacon to market, wharf, church, foundry, barracks or bluff.
Bows include arrows; Graviton includes redstone. Every item keeps its identity through
reveals, claims, enchanting, augmentation, lockers and trident returns.

Legendary signatures include Stormcaller, Frostbite, Graviton, Repeater, Whirlwind,
Tidebreaker and Riftblade. Copperguard arcs three HP to two nearby enemies when blocking
(six-second recharge). Briarplate slows three nearby ordinary enemies after taking damage
(eight-second recharge). Trailwarden leaves slowing patches while sprinting (three-second recharge).
Mythic signatures introduce additional play loops:

| Equipment            | Mechanic                                                                                                                                              |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stormglass bow       | Three fully drawn hits charge the next storm shot: two redstone, twelve HP to at most five targets, ten-second recharge                               |
| Wayfarer sword       | Set a five-second anchor, then return with an eight-HP burst: two redstone, twenty-second recharge; obstructed or dangerous destinations are rejected |
| Echoheart chestplate | Store up to twelve actual HP damage; the next class ability grants up to six absorption HP to nearby teammates for eight seconds                      |
| Faultline shield     | Store up to twelve blocked HP; releasing the shield erupts in a cone hitting at most six targets, twelve-second recharge                              |

Held-use state is checked every server tick against a single 250ms firing
deadline. An early tick cannot postpone a shot by another complete firing period,
and delayed ticks do not cause catch-up bursts. Real-server cadence tests observe
native projectile launches and acknowledged release/weapon switching; Mineflayer's
local physics ticks are not a server clock.

Signature damage uses normal ownership and boss protections, requires line of sight, and
cannot recursively trigger itself. Swapping equipment retains recharge timers.
The Runeforge explicitly selects held, offhand or equipped armor. Augmentations I–III cost
12/24/36 emeralds, repair equipment and preserve its rarity and signature. Weapons gain
1.15/1.35/1.55 damage multipliers plus compatible augmentation effects; armor reduces incoming
damage by 2/4/6% per piece, capped at 20% total; shields reduce disable cooldown by 10/20/30%.
Returning tridents reserve their original slot against automatic rewards. Manual occupants
move safely to another inventory slot or the locker; a full inventory and locker leave the
return pending. Loyalty, ordinary pickup and round-end recovery share one return path.

Station menus put categories in the first row, a divider in the second, recipes below,
and maintenance actions in the footer. The lower inventory allows ordinary rearrangement;
menu icons, the ability compass, and transfers across menu boundaries remain protected.
Private locker deposits require an explicit shift-click.

Three plane parts are scattered through quarry, foundry and ramparts.
Each player carries one part and installs it at the airstrip. Leaving
returns undelivered cargo. Power plus all three parts permits a flight to the
offshore forge. Players board individually over five seconds; rounds continue
and enemies redeploy toward occupied areas with their health and counts intact.
A return station operates independently. Later departures require three fuel
pickups and at least one cleared round since the previous departure.

Defeated enemies drop field salvage at an eight-percent chance, with a shared thirty-second
cooldown, a twenty-second lifetime, and at most one outstanding pickup. Wildgrowth creates
an eight-second healing grove. Redstone Surge chains the next three attacks. Resonant Shard
halves remaining class recharge and empowers the next ability within fifteen seconds.
Copper Pulse deals bounded local damage and staggers ordinary enemies. Mason's Echo gradually
restores nearby barricades and charges nearby traps. Drops are introduced within eight blocks;
a first encounter waits two seconds before collection. Item and label flash every
250 ms during the final five seconds; collection remains available during flashing.

First-encounter tips use a validated dependency DAG covering gathering, crafting, enchanting,
banking, route unlocks, defenses, power, boons, the cache, rarity, travel, augmentation, classes,
revival, every encounter family, boss, cast shape, field drop and equipment signature.
When several contexts apply, one earliest unseen prerequisite is taught. Tips appear in chat
and the action bar for six seconds, with twelve seconds between tips. Boss casts, downing and
other priority feedback interrupt without marking the tip complete. Completed topics and
preferences persist through asynchronous idempotent database writes; debug practice uses
session-only changes. `/survival tips on|off|reset` controls delivery, and `/survival guide`
keeps the catalog browsable. All six classes show XP thresholds, current progress, selection
and specialization details; debug lobbies permit all classes without granting persistent XP.

Debug rounds 1–1,000 use the ordinary shared lobby and ready countdown. Teammates
join without debug permission. Presets use starter equipment at 1–3, iron at
4–7, augmentation I at 8–14, II at 15–24 and III at 25+, with matching supplies,
routes, power and plane progress. Debug play writes no XP or leaderboard results.
An active run or conflicting lobby cannot be fast-forwarded.

Placement is controlled by strict `arena/survival.yml`; admission also requires
the managed `the-storm-survival-enabled` flag for the player. Missing Flags
bootstrap or failed evaluations keep admission closed. Startup validates the
authored blueprint and resets gates and defenses before opening admission.
See the wiki's **How to provision The Storm settlement** for placement and recovery.

### Rustworks survival

`/arena join rustworks` enters a separate one-to-four-player Zombies run. Its
192 × 200 protected footprint is 1.5 times Settlement's, with 23,040 combat
blocks across 24 districts. Paid districts are 53–75% of the original Settlement's average
district area. Interlocking loading bays connect rail yards, workshops, copper mills,
boiler courts, planted yards, a slag vault, and an airship hangar. Ground rises
eight blocks across long slopes; doors and combat routes remain on those slopes.

Railhead and Workers' Canteen are open initially. Signs charge 6–11 emeralds
per district; districts with two connecting routes require both neighbors.
Power is in Generator House, Pack-a-Punch in Blast Furnace, and the mystery box
rotates between Freight Sidings, Glassworks, and Airship Hangar. Three banks
serve Railhead, Copper Foundry, and Slag Vault. Six barricades and six traps
provide repair and defense opportunities. Sixteen gathering nodes cover the
same twelve material kinds, with no more than two nodes per material.

Plane parts are in Boiler Court, Textile Mill, and Control Room. Assemble them
at the hangar to reach the remote salvage forge. The station, lobby handbook,
ready controls, classes, gear recipes, boss scaling, and debug-round behavior
use the same survival rules as Settlement. `/arena join rustworks <round>`
requires `thestorm.arena.debug`; `/arena spec rustworks` watches its run.

`arena/rustworks.yml` owns its geometry and fixtures; `arena/survival.yml` owns
the shared classes, recipes, and loot rules. Each enabled map has an independent
runner, gates, enemies, bank, and run inventory. Character progression is shared.
Both maps use the existing survival admission flag. Startup checks every enabled
map before opening arena admissions: install the authored world geometry before
enabling a new map in production.

Rustworks occupies its own void world, `rustworks`, at X−96–95, Z−100–99, Y68–103;
its lobby is at −78.5,73,−79.5 and exit pad at X−98, Z−80, Y72–74.
Provisioning targets use the map ID: `/rustworks preview`,
`/rustworks apply <token>`, and `/rustworks restore <token>`. Disable Rustworks
in its own configuration before provisioning. Previews retain the same wilderness,
block-budget, backup, and ownership checks as Settlement; do not enable it until
the map has been installed and verified. World identity isolates the maps even where
their coordinates overlap. Leaving restores the player's saved world and position.

Arena startup loads its configured region chunks asynchronously before checking
loot chest blocks or clearing remnants of an interrupted game. Admission stays
closed if any chunk or chest is unavailable. Vault rewards stay in the database
while delivered items and their receipt await a player-data save; a later login
retires those rows. A reward whose whole item bundle does not fit remains queued
until the player frees inventory space.

## Conventions

## Wilderness mob progression

Distance from spawn, depth and the moon set the potential level of natural
hostile spawns in survival worlds. The least playtime among players within
128 blocks who can drive spawning sets the actual ceiling. The mobs module
counts activity through Essentials and pauses the clock during AFK and offline
time. On first startup it seeds the clock from the larger of each player's
locally saved Stats and Beginner's Luck active totals.

The server runs vanilla Normal difficulty; `mobs.yml` `progression` makes The
Storm hard once a player has progressed. Progress is
`(active / fullDifficultyAfter) ^ easeExponent` (150 hours, squared), so the
early hours stay close to vanilla and the climb steepens later. Progress sets
the spawn ceiling (`1 + floor(progress × 99)`) and, per player, the damage any
non-player creature deals them outside sealed minigame worlds, from ×1
(Normal) to `playerDamageAtFull` (×1.5, vanilla Hard's damage over Normal).
`ProgressionDamageListener` applies the factor to melee, projectile, explosion
and thrown-potion damage, mirroring the damage vanilla's difficulty scales.
Beginner's Luck's reduction multiplies with it.

| Active hours | Progress | Level ceiling (was) | Mob damage to the player (was) |
| ------------ | -------- | ------------------- | ------------------------------ |
| 0            | 0%       | 1 (1)               | ×1.00 (×1.5)                   |
| 12           | 0.64%    | 1 (12)              | ×1.00 (×1.5)                   |
| 50           | 11%      | 12 (50)             | ×1.06 (×1.5)                   |
| 75           | 25%      | 25 (75)             | ×1.13 (×1.5)                   |
| 100          | 44%      | 45 (100)            | ×1.22 (×1.5)                   |
| 150 or more  | 100%     | 100 (100)           | ×1.50 (×1.5)                   |

Reaching 150 active hours makes level 100 possible in the hardest areas,
including deep caves in the outer reaches of Map2 and the far Nether. Hard's
other effects are deliberately not restored: zombies breaking doors, zombie
reinforcements, every villager a zombie kills converting, longer cave spider
poison, more raid waves, higher regional difficulty and starvation to death.

Health, damage, speed and armor grow gradually with level. Eligible mob types
gain a distinct move at level 25 and a second at level 50. Both use the
effective level after Beginner's Luck. Special moves require five seconds of
engagement and share an eight-second local cooldown across nearby mobs.
Level-50 moves mark their direction or landing area before resolving.

## Beginner's luck

The mobs module offers personal wilderness protection through the managed
`the-storm-beginners-luck-enabled` flag. The fallback is off. The flag inventory
declares it enabled in beta and production. Check the live ts-mc setting with
`toolkit flags get minecraft/tsmc the-storm-beginners-luck-enabled`.
`mobs.yml` defines six hours of near-peaceful combat followed by a smoothstep
ramp (`3t² − 2t³`, flat at both ends) to ordinary difficulty at twelve hours.
Every account, including returning
players, starts a fresh allowance on its first enabled session. The mobs-owned
SQLite clock checkpoints active time through Essentials' activity/AFK feed;
it excludes offline and AFK time, includes active minigame time, and survives
reconnects, restarts and flag disable/re-enable. It never imports historical
playtime or depends on analytics. `/beginnersluck` shows the phase, current
damage, mob cap, skill XP bonus (from the skills module's `BeginnerXpBonus`
service) and active hours left. Players are greeted when a fresh allowance
first loads (once per server run), and told when the ramp starts, at two hours
and thirty minutes left, and when it ends; a heads-up that would fall inside
the calm period is skipped.

Up to `maxAggro` (three) levelled hostile mobs can gather near a protected
player; further natural spawns are refused and additional mobs cannot join that
fight. The cap grows with the ramp to `finalMaxAggro` (eight) and lifts at
twelve hours. For six active hours, mobs within 64 blocks of a protected
player, and existing mobs engaging them, become actual level one; incoming
hostile melee, projectile and explosion damage is reduced by 90%.
From hours six to twelve, levels and incoming damage rise to normal. Normal
here is the wilderness progression's own damage and ceiling, which at twelve
active hours are still level 1 and ×1.003 vanilla Normal, so the allowance hands
over to a gentle start rather than to Hard. Overlapping
beginners use the gentlest applicable level. Nearby veterans see and fight the
same weaker mob, without receiving the beginner's personal damage reduction.
Natural levels persist separately and return when protection stops applying.
Level changes never refill health, player-given names are preserved, and bonus
XP/loot use the lowest applied level so restored mobs cannot pay inflated rewards.
PvP, bosses, environmental hazards and sealed minigame worlds retain their
ordinary rules. Flag evaluation runs asynchronously; unavailable or false
evaluations pause the allowance and restore normal combat.

Beginner’s Luck prevents damage in both directions between a protected human
and survival Citizens NPCs, including story characters and roaming companions.
The NPC damage listener checks the cached `BeginnerStatus` before combat tags,
offenses or companion death processing. Protection covers the full twelve
active hours and the time spent waiting for a player’s status. An explicit
disabled decision or an expired allowance restores ordinary NPC combat.
Players can talk, train, and trade throughout their allowance. The NPC truce
stays binary at twelve hours, while the skills module's beginner XP bonus
(`skills.yml` `beginnerBonus`, skills below level 50) scales with
`BeginnerStatus.Status.strength()`: full while calm, tapering to zero at twelve
hours.

## Command travel

`/spawn`, `/home`, `/back`, `/warp`, `/tpa`, `/tpahere`, and `/rtp` each have
a base crystal price and their own cooldown. Paid world-spawn routes use the
warp rate. Each paid arrival adds 10 crystals to the payer's next paid trip,
up to 50 extra across all commands. The surcharge resets after 20 minutes
without a paid arrival. The command cooldown starts on arrival.

Both TPA directions charge the requester. RTP is free for the first seven days
and still has a cooldown. Stargates and vanilla travel are free. Leaving spawn
skips the warmup. `/tpinfo [category]` shows the current price, cooldown,
readiness and time until the surcharge resets. A successful wilderness search
sends one LiveMap link. A failed search can be tried again immediately, up to
six passes before it gives up.

Right-clicking a bed saves one respawn home named `bed`. It does not count
toward the three-home limit, and the last bed replaces it, including a bed in
another world. `/home` with no name goes there; `/home <name>` still goes to
the other homes. Death respawns at a safe spot in that column after the bed
block is broken, or at spawn if the column is blocked. A town that no longer
allows the player still redirects that respawn. On startup, each player's saved
respawn is copied into that home when they do not already have one, including
when the bed block is already gone.

Recovered destinations are ordinary editable homes, listed with `/homes`.
The newest recorded main-world destination is imported as `home`; distinct older
destinations use `map1` or `map2`, and surveyed owner destinations use `town`.
Existing names and vanilla respawns are preserved. Name collisions use the map
name and, if needed, a numeric suffix. Identical locations are imported once.
After saved vanilla respawns have been read successfully, the newest archived
respawn also supplies the reserved `bed` home for players whose native respawn
is missing. Existing bed homes remain authoritative. Town destinations never
become beds. The normal bed listener restores that saved respawn on joining.
Players can rename or delete these homes normally; durable import receipts stop
a deleted destination from returning after restart. Later edits and travel use
the ordinary home limit, pricing, cooldowns, protection and safe-landing checks.

Returning players receive ordinary home, town and RTP guidance when first seen
by Essentials. Their current position is retained. The bundled catalog only uses
explicit original `SpawnWorld=world` records, mapped to 2015 `world` or 2016
`map2`; unknown worlds are not inferred. Changed source evidence fails the
import rather than overwriting it.

Essentials publishes `TeleportTravel`: one reservation, warmup, guard,
payment, refund, and delivery-confirmation flow. The starter compass uses a
complimentary path that skips the quote, the charge, the warmup, and the RTP
cooldown. QoL supplies RTP's destination search and existing first-seen
timestamp. The landing chunk remains held through delivery. A successful
command trip records its cooldown, timestamps any paid arrival, and clears the
charge in the same database transaction. Cancelled, refunded and free trips
leave the paid arrival history untouched. Prices live in `essentials.yml`.
`rtp.yml` owns search and landing settings.

Migration preserves existing cooldowns and starts the paid arrival history
empty. Pending charges remain recoverable. Legacy RTP refunds keep their
original ledger keys and finish before shared travel opens.

## AI staff

The `tickets` and `agent` modules provide ticket tracking and proactive chat
enforcement through the `storm-brain` service (`packages/storm-brain`). Operator
guidance lives in the repository wiki at `packages/docs/wiki/src/content/docs/`:
`explanation/the-storm-ai-staff.md`, `how-to/review-ai-staff-decisions.md`, and
`reference/the-storm-agent.md`.

Ticket reports are private. When a ticket is filed (in game or with the
Discord `/ticket` command), escalated, reopened or triaged, the tickets module
asks the discord module's relay to DM the full ticket to the owner
(`discord.yml` `owner.discordUserId`) with notifications on: id, server,
category, priority, reporter, location, report text, triage evidence and a
`/ticket view <id>` hint. Claims and resolutions send nothing, and no ticket
event posts to the relay channel.

A ticket's category is `grief`, `theft`, `cheat`, `chat`, `appeal`, `feedback`
or `other`. A leading category word on `/ticket` sets it, the Discord `/ticket`
command takes it as an option, and `/feedback <text>` files a `feedback` ticket
(ideas and opinions rather than problems). Its confirmation points players at
the Discord `#feedback` channel for public discussion. The category is stored
as its lowercase id, so adding one needs no migration. Feedback tickets never
breach the agent sweep's `slaAfterMinutes`, so they are not escalated and do
not DM the owner a second time; the sweep still re-drives an untriaged one.

Ticket and comment number counters are seeded from existing SQLite rows and
keep their high-water marks through player erasure. Support case links pair
the assigned Support case ID with the server, ticket number and original
creation time. The creation time distinguishes historical tickets assigned
the same number. The Support requester adapter qualifies the player UUID by
server before querying Support.

Before exporting a reviewed server's ticket history, use
`:tickets:fenceSupportExport` with `status <server> <sqlite-file>` to read its
current state, then `freeze <server> <sqlite-file> <run-uuid>` for the approved
run. SQLite blocks ticket, comment, triage and ticket-linked decision writes
for that server while the fence exists. Take a SQLite backup through a
read-only connection while the fence is active. Set the private backup to
`journal_mode=DELETE` before inspecting it with the Support history tool. This
lets the reader open a standalone file without SQLite WAL sidecars.

Pass the same run UUID to the Support history tool on inspect and import.
Use `:tickets:reconcileSupportLinks` to preview and apply that reviewed receipt.
After confirming the exact receiver and Paper rollout, run
`authorize <beta|prod> <server> <digest> <receipt-file> <sqlite-file> <run-uuid>`.
After that receipt authorizes the writer, Paper uses the scoped Support intake,
staff and erase credentials on its next start. Both the ticket service and
the Agent journal use the same authority. The Agent journal stays local for
review and moderation. Account reset erases Support data first and then
deletes the subject's retained SQLite tickets and Agent evidence in one
transaction.

The in-game ticket and feedback commands and the Discord ticket form tell
players that OpenAI may check ticket text for harmful content before staff
review. Publish these entry points before screening imported TSMC tickets.

After verifying live Support history and the writer for the exact server,
use `preview-retire <beta|prod> <server> <digest> <receipt-file> <sqlite-file> <run-uuid>`
with that same receipt. With Paper stopped, repeat with `retire` to remove the
reviewed legacy ticket, comment and triage rows from the live database. The
command checks the recorded writer authority and exact applied links. It
rejects references from other servers and preserves the shared schema,
Support case links, ticket number reservations, and the live Agent journal.
Run the preview again to confirm zero legacy tickets before restarting Paper.
Keep the existing backup retention schedule.

`thaw <server> <sqlite-file> <run-uuid>` restores the legacy writer before
the authority switch. After the switch, returning authority to SQLite
requires reconciling subsequent Support writes.

The economy keeps one balance per account and currency. `CurrencyId` names
them: `crystals`, the survival currency every shop, town, quest, track,
arena and teleport uses, and `snd_credits`, Search and Destroy credits. Amounts are
`Money(CurrencyId, amount)`; amounts of different currencies never add up,
compare or convert, and every caller names its currency. `economy.yml` lists
each currency's singular, plural and symbol (`crystal`/`crystals`/`CR`,
`Credit`/`Credits`/`RC`), and the published `MoneyFormatter` writes amounts
with them. `/balance` lists every currency, `/pay` moves crystals,
`/baltop [currency]` ranks one currency (crystals by default), and
`/eco give|take|set <player> <amount> [currency]` corrects one through a
ledgered transfer with the server. Migration V4 rebuilt `economy_account`
(keyed by kind, id and currency) and `economy_ledger` (with a currency
column), copying every row, id and the ledger's id sequence as `crystals`.
Economy migration V5 adds Festival Tokens, preserving existing balances and
ledger history. NPC catalogs state `currency` and `availability`. `/shop
<catalog>` opens a seasonal catalog while its event is active. Shops migration
V9 records trade currency after the quiet-owner settings migration; crystal
market statistics only count crystal trades.

The economy `Wallets` port supports a stable `KeyedTransfer` for compensating
payments. It stores the operation key with the ledger row, returns the same
receipt for an identical retry, and rejects reuse of the key with different
transfer details, including another currency. `receiptFor` lets a caller
reconcile an uncertain result. Ordinary unkeyed transfers keep their existing
behavior.

Legacy QoL RTP obligations are reconciled with their original keyed ledger
contract before shared travel is available. New RTP charges use Essentials'
attempt store. The search throttle is recorded before loading destination
chunks, so cancelled warmups, failed searches, and refused charges cannot
repeat costly scans immediately. It is separate from successful-travel usage.

Paid Essentials teleports use the same keyed ledger contract. Essentials writes
an attempt before charging and clears it after arrival and usage persistence or
after a keyed refund. On module startup, it checks each unfinished attempt
against the ledger and the mover's saved arrival receipt. A matching receipt
completes usage accounting with the original arrival time. A charged attempt
without a matching receipt receives a keyed refund.
A failed recovery keeps Essentials teleports unavailable
until the ledger or database can be reconciled.

- NullAway (JSpecify mode) runs as an error on every `@NullMarked` package.
  Every main package must be `@NullMarked` or explicitly `@NullUnmarked`:
  NullAway's `RequireExplicitNullMarking` fails the build on a package with
  neither, and the root `java-null-unmarked` quality ratchet holds the
  `@NullUnmarked` count so it can only fall.
- Error Prone with Picnic's checks; `-Xlint:all -Werror`. Warnings fail the build.
- google-java-format via Spotless; PMD enforces the repository's complexity
  limits (cognitive 15, cyclomatic 20, depth 4, at most 4 parameters) and bans
  empty catch blocks, whatever the exception variable is named. Each
  project's Gradle `lint` task runs Spotless and PMD on every source set
  (`main`, `test`, `e2e`, `gametest`); only the generated jOOQ and
  copy-catalog sources are skipped.
- A PMD ratchet holds the rules existing code still breaks
  (`plugin/config/pmd/ratchet.xml`): methods over 100 lines, types with more
  than 30 methods, records with more than 4 components, catching a generic
  exception, a catch that returns a literal, and files PMD cannot analyse.
  `lint` also runs one `pmdRatchet<SourceSet>` task per source set, and
  `lint:jvm` then runs `scripts/pmd-ratchet.ts`, which fails when a (rule,
  file) count rises above `plugin/config/pmd/ratchet-baseline.json` or falls
  below it without `bun scripts/pmd-ratchet.ts --update`. A count rises only
  through `bun scripts/pmd-ratchet.ts --update --allow-increase`, which prints
  each increase and writes it into the baseline, so the baseline diff is the
  review surface. Java files over 500 lines are held by the root quality
  ratchet instead.
- ktfmt via Spotless formats every `*.gradle.kts` and the build-logic Kotlin;
  Kotlin build-script and Gradle warnings fail the build.
- Expected failures return `Result`; exceptions mean a broken invariant.
- Config and content parse strictly into records with `StrictYaml`: unknown
  keys, missing properties and nulls are errors, and records validate
  themselves in compact constructors.
- Storage is one SQLite file. Each module owns
  `src/main/resources/db/migration/<module>/` and its own Flyway history
  table; modules that use SQL apply `storm.jooq-conventions` to generate typed
  jOOQ classes from those migrations. Writes go through
  `StormDatabase.write` (one writer thread); never block the main thread on a
  future.
- A skipped test fails the build. MockBukkit reports unimplemented Paper APIs
  as skips, so a skip proves nothing.
- Dependencies are locked (`gradle.lockfile`) and checksum-verified
  (`gradle/verification-metadata.xml`).

## Survival death messages

The `messages` module loads its death templates from
`server/owned/plugins/TheStorm/deaths/`. Use `environment.yml` for hazards,
`mobs.yml` for creatures, named NPCs (`npc.any`) and their attacks, `players.yml` for PvP, and
`sequences.yml` for a hit followed by a hazard. Each pool has three lists.
The module draws `plain` 50% of the time, `playful` 35%, and `throwback` 15%,
then picks a line uniformly from that list.

Use plain text with `{player}` for the victim. Rules with a known attacker
can also use `{killer}`. Weapon rules can name the observed item with
`{weapon}`. The module checks rule keys and placeholders at startup.
Describe a recent hit with “after.” Reserve knockback wording for a recorded push.
The history covers the last eight combat observations in the current life,
up to ten seconds, and clears when the player teleports or changes worlds.
The broadcast limit remains in `messages.yml` under `deaths.spam`.

## Game announcements

The `messages` module publishes the `GameAnnouncements` port (`messages.app`),
which other modules call to announce minigames to the whole server:

```java
void announce(String game, Kind kind, Component message, Eligibility eligible);
```

Each announcement is sent as `[Games]: <message>` to online players (never
Citizens NPCs) who have not muted the games channel with `/toggle-games` and
whom `eligible` admits; a failed eligibility check counts as no. The pure
`AnnouncementCadence` rule lets each `(game, kind)` pair through at most once
per 60 seconds, so a lobby opening never holds back the same game's result.
The `the-storm-game-announcements-enabled` flag (server-wide, evaluated per
announcement through `ManagedGameplay` for the system actor) turns the whole
feature off; a Flags outage keeps the production default, on.
Eligibility and the flag are evaluated off the main thread and the message is
delivered on it. `GameAnnouncements.line(text, label, command)` builds the usual
`text · [label]` shape with a clickable button.

| Game                         | Lobby opened             | Started                         | Finished                                |
| ---------------------------- | ------------------------ | ------------------------------- | --------------------------------------- |
| Search and Destroy (`rwf`)   | `[Join]` → `/snd join`   | `[Watch & queue]` → `/snd join` | `<team> won on <map>` · `[Join next]`   |
| Mob Arena (`arena:<id>`)     | `[Join]` → `/arena join` | `[Watch]` → `/arena spec`       | `reached wave N` · `[Join next]`        |
| Survival maps (`arena:<id>`) | `[Join]` → `/arena join` | `[Watch]` → `/arena spec`       | `[Join the next run]`; round milestones |

Search and Destroy follows `MatchHeadlines` and only reaches players the `/snd
join` rollout (`JoinGate`) admits; during a live match `/snd join` spectates and
queues the player for the next one. The Mob Arena follows `ArenaHeadlines`
(late joins are impossible, so a start offers watching). Survival maps announce
from their runner and only reach players the survival rollout admits.

## Seasonal events

`seasonal.yml` defines annual events in `America/Los_Angeles`. Each event has a
storm-theme catalog `theme`, an inclusive `firstDay`/`lastDay` window (a window
may cross New Year; it then belongs to the year it starts in), its own copy
(in-game MiniMessage lines plus Discord and forum text for the announcement
workflow) and a list of typed `activities`:

| Activity  | What players do                                                                                                                                                            | Rewards                                                            |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `doors`   | Open authored doors near the main-world spawn. `daily` doors open once a day each (up to `visitsPerDay`); `advent` door _i_ opens on day _i_ of the event, once per event. | One weighted outcome per visit                                     |
| `hunt`    | Click collectibles floating at authored world positions.                                                                                                                   | Tiers at _N_ finds; `/seasonal top <hunt>`                         |
| `goal`    | Feed a server-wide counter shown in a boss bar.                                                                                                                            | Every player at or above `minContribution` earns each tier reached |
| `contest` | Score a per-player metric.                                                                                                                                                 | Prizes by rank after the event ends; ties share a rank             |
| `drops`   | Kill ordinary mobs.                                                                                                                                                        | A chance at a themed item, higher for levelled mobs                |
| `xpBoost` | Earn skill XP while the event is active, optionally on weekends only.                                                                                                      | The configured multiplier                                          |
| `quests`  | Take seasonal quests named in `quests` and check them in `/quests`.                                                                                                        | The quest's configured rewards                                     |
| `npc`     | Find a seasonal visitor named by `npc` in Spawn.                                                                                                                           | Dialogue, quests, or a shop                                        |
| `shop`    | Use `/shop <catalog>` to open the seasonal market.                                                                                                                         | Purchases paid in Festival Tokens                                  |

Goals and contests count one metric: crops harvested, fish caught, hunt finds,
blocks placed, items crafted or mobs killed (each optionally limited to named
materials or mobs), completed quests, or items handed in with `/seasonal deliver`.
A counted block broken again in the same session takes its placement back.
Rewards include items, crystals, spell scrolls, Storm Shards, Festival Tokens
and granted titles. Contributions require survival mode outside sealed creative
and minigame worlds.

Progress lives in SQLite (`db/migration/seasonal`): door visits, hunt finds,
per-player tallies (a goal's total is their sum), contest settlements and
reward claims. Every grant is a claim keyed by event, year, player and reward,
recorded in the same write transaction that decided it, so a repeat is a no-op.
Claims hold their encoded rewards and wait for an online survival inventory.
Keyed currency transfers and title grants complete before physical rewards
and receipt messages. A failed payment leaves the claim pending, and a return
from a temporary inventory retries deferred rewards after the restore finishes.
Door visits moved from
player persistent data (`thestorm:seasonal_<event>`); those per-day keys are no
longer read.

Nothing runs on a timer. Hunt collectibles are non-persistent item displays
with interaction boxes, spawned on chunk load while their hunt runs and never
saved with the world; a player's found ones are hidden from them. Contributions
are saved in a batch a few seconds after the first unsaved one, which redraws
the goal bars, broadcasts tier milestones and delivers rewards. Displays, bars,
contest results and pending rewards catch up when the module enables, when a
player joins, and when the console runs `/seasonal broadcast`.

The Winter Vigil lantern replaces the Spawn Town fountain from three days
before the event through three days after it. Paper reconciles the reviewed
footprint on startup and when players join. The production
`the-storm-seasonal-fountain` Temporal schedule calls the console-only
`/seasonal reconcile-fountain` every 15 minutes while the server is available.
Paper defers changes while a player occupies the footprint. It restores the
captured fountain states, including flowing water, after the buffer ends.

The command returns a `SEASONAL_FOUNTAIN` status. `DEFERRED` means a later
reconciliation can finish the work. `DRIFT` means the live footprint differs
from the approved layouts or contains recovery metadata for a different
layout. Inspect the region before changing the reviewed snapshot. The
seasonal-events kill switch also sends the fountain back to its original state.
Restore and verify the fountain before shipping a revised snapshot.

`/seasonal` lists running and upcoming events with your progress,
`/seasonal top <activity>` shows a hunt, goal or contest leaderboard, and
`/seasonal deliver` hands in the held stack. The console-only
`/seasonal broadcast <event> <reminder|start|lastDay>` sends the event's
in-game announcement. The `ActiveSeasons` port makes seasonal catalog, quest and
NPC availability follow the same calendar and kill switch. Festival Tokens
carry over between events. The Winter Vigil Market is available through
`/shop winter-vigil` while Winter Vigil is active.

With `the-storm-seasonal-presence-enabled` on, an active event supplies the
server-list MOTD's second line, a line in the player tab footer, and a banner
on join and `/motd`. The server list reads the calendar at ping time. Online
players' tabs refresh on joins, seasonal broadcasts, and observed flag changes.
The ordinary presentation resumes on the next read or refresh after the event
closes or either seasonal flag is disabled.

The `the-storm-seasonal-events-enabled` flag is a kill switch, read server-wide
through the shared `ManagedGameplay` rollout reader when the module enables and
again at most once a minute on player joins. During a Flags outage in
production it keeps its declared default (on); an evaluation error keeps the
last answer, which starts as off.

Doors are lower halves relative to the preserved Bukkit spawn `(0,65,0)`.
Stormnight (October 25–31) has daily trick-or-treat doors at the 11 existing
spawn-town doors, a jack-o'-lantern hunt and candy drops, drawing on the 2015
trick-or-treat hunt. The Winter Vigil (December 24–January 1) has nine advent
doors, a present hunt and the "Light the Vigil" lantern goal.

- Code copied from GPL/LGPL plugins keeps its license header.

## Grave recovery

The grave storage migration keeps the original V1 checksum. It refuses to run
while the old chest-based `qol_grave` table has rows, because those items live
only in world chests. Before enabling the new QoL module on an installation
that ran the old implementation, collect or expire those chests with the old
module and confirm the table is empty. The migration then creates the SQLite
item store without discarding any chest contents.

The QoL module stores grave stacks in SQLite. A death first saves a handoff in
the player's data with their emptied inventory, then creates the grave. Taking
items first reserves them in SQLite, saves the recipient's inventory and a
claim receipt to player data, then deletes the stored stacks. A restart or
rejoin reconciles unfinished handoffs.
If another death occurs before the first handoff settles, its items use vanilla
drops so the saved handoff cannot be overwritten.

Expired grave items and owner inventory overflow remain in SQLite as pending
ground drops. Tagged `ItemDisplay` entities are replaceable views; nearby
players collect them through the same saved receipt path. Overflow is owner
only until the grave expires, then anyone can collect it. Loaded chunks are
reconciled at startup and on chunk load. Interaction and nearby player movement
also trigger expiry in chunks that stay loaded. Collection resumes once QoL
has hydrated the grave registry.

LiveMap shows each saved, nonempty grave on its world's public **Graves** layer,
including during the owner's recovery window. Its label shows the owner and
the grave block coordinates. Emptying, expiry and account reset remove the
marker. The QoL module rebuilds the layer from the registry when BlueMap reloads,
without loading terrain chunks.

With `the-storm-grave-labels-enabled` on, each standing grave head carries a
floating label: `☠ <owner>'s grave` over `Owner only · unlocks in 1h 40m`,
`Open to everyone · expires in 6d 22h`, or `Breaking open`. Labels are
unsaved `TextDisplay` entities tagged `thestorm:grave_label`, driven by the
grave lifecycle rather than a timer: a saved death adds one, a chunk load
restores missing labels and removes strays, nearby movement and clicks refresh
the countdown, and emptying or expiry removes the label with the head. QoL
reads the flag server-wide through `ManagedGameplay` at startup and again, at
most once a minute, when a grave event happens; turning it off removes every
label. During a Flags outage, production keeps the last value it read, or
the declared default (on), and other deployments leave labels as they are.

## Beacon effect repair

A vanilla client presets a beacon's screen with the effects the beacon has
stored, and the server disconnects anyone who confirms effects the beacon's
tier cannot power ("tried to set invalid beacon effects"). Beacons whose
pyramid was removed keep their old effects, so confirming them kicked players.
When a player opens a beacon, QoL computes the pyramid tier from the blocks
beneath it, the way vanilla does, and drops stored effects that tier cannot
power: it keeps the primary effect alone when that is still allowed, otherwise
it clears both. It logs `beacon-effects-normalized` and tells the player. The
tier comes from the blocks, not the beacon menu, so an intact pyramid keeps its
effects even before its beacon ticks after a chunk load; if part of the pyramid
is in an unloaded chunk the beacon is left alone. Vanilla still rejects
effects during the few seconds before a freshly loaded beacon ticks, or while
its beam is blocked, because the menu tier is 0 then; that rejection no longer
kicks (see [Forgiven kicks](#forgiven-kicks)).

## Forgiven kicks

The stats module's `KickExemptionListener` cancels these vanilla kicks, each
within a narrow limit from `server/owned/plugins/TheStorm/kicks.yml` (every
value is required; there are no defaults). Every other kick, and these kicks
outside their limits, go through unchanged.

The managed flag `the-storm-join-movement-grace-enabled` allows one movement
recovery per human connection before five seconds have elapsed since joining.
For a floating kick, Paper resets the flying timer and keeps the connection
open. For an extra finite position update in the same client tick, the packet
listener drops the extra update and keeps the first. Both paths share one
recovery. Grim continues to record findings and maintain its cooldowns.

| Kick (Paper cause)                        | Forgiven when                                                                                                                                                    | Limit                                                                                                                                    |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Floating too long (`FLYING_PLAYER`)       | A Bedrock (Floodgate UUID or Geyser brand) player was hit by an explosion: explosion damage or Paper's `EntityKnockbackEvent` with cause `EXPLOSION`.            | `bedrockExplosionWindowMillis` after the latest explosion. Vanilla kicks after 80 floating ticks (4 s), so the value must be above 4000. |
| Floating too long (`FLYING_PLAYER`)       | Otherwise, the player has enough vanilla play time (`PLAY_ONE_MINUTE`) and a token left; see [trusted floating](#trusted-floating).                              | `trustedFloating` tiers, at most `maxPerHour` (no more than 3) forgiven floating episodes per hour.                                      |
| Spam (`SPAM`)                             | The player is in the `creative` world. A Litematica paste sends commands faster than vanilla's command throttle (about 10 in a burst, then 1 per second) allows. | `creativeSpamCeiling` forgiven kicks per burst; the next one kicks. A burst ends after `creativeSpamBurstGapMillis` without a spam kick. |
| Invalid beacon effects (`ILLEGAL_ACTION`) | The kick reason is vanilla's beacon rejection (`multiplayer.disconnect.generic`) and the player has a beacon open.                                               | None. The server has already refused the effects; the player keeps the payment item.                                                     |

Paper has no per-world command-throttle setting (Spigot's `spam-exclusions`
is global and by command name), so the creative ceiling is enforced on the
kick. While a floating kick is forgiven, vanilla skips the rest of that
player's connection tick, so the window is kept short. Each forgiven kick
counts on `thestorm_kick_exemptions_total{cause,exemption}` (the lowercased
Paper cause, matching `thestorm_player_kicks_total`, and the exemption, such
as `trusted_floating`) and becomes an `exempted=` entry in the
player's kick evidence, so a later real kick shows it. The first forgiven kick
of each explosion or spam burst, and every beacon one, logs a `kick-exempted`
line with the player, cause, exemption, position and evidence.

### Trusted floating

Laggy connections trip vanilla's floating check, so regulars get a small
allowance. Each player has a token bucket whose size and continuous hourly
refill are the rate of their play-time tier (`trustedFloating.tiers`: from 2 h
one per hour, from 10 h two, from 20 h three; below the first tier nothing is
forgiven). One token covers one floating episode: vanilla repeats the kick
every tick until the client lands, and repeats within `incidentMillis` of the
first forgiven kick are free. The Bedrock explosion rule is checked first and
spends no token.

Grim runs evidence-only, so the vanilla kick is what stops a flyer. A Grim flag
from a `movementChecks` check (`Simulation`, `GroundSpoof`, `Timer`, `Phase`,
`NoFall`, matched like Grim's punishment groups) stops forgiveness for
`movementFindingCooldownMinutes` and empties the bucket, which refills only
from the end of the cooldown; `MovementFindings` logs
`floating-allowance-paused` when a cooldown starts. Buckets and cooldowns are
kept by UUID across quits, so relogging refills nothing; the stats domain task
prunes full buckets and ended cooldowns, and a server restart clears them. A
floating kick that is not forgiven adds `exemptionDenied=below_threshold`,
`no_tokens` or `movement_finding` to the kick evidence, which the bounce row
and `session-quit` line carry.

## World signs and recovery

Chest-shop definitions come from the current sign, its connected inventory and
world metadata. SQLite keeps a rebuildable index; balances, trade receipts and
restoration receipts remain durable database records. Startup guards shop
interactions until that index has loaded and loaded chunks have been reconciled.
Definitions are rediscovered as chunks load, and each trade rechecks the current
sign before committing its quoted price.

Full account resets retain a durable revocation generation in core storage.
Ownership and grants in world metadata carry the generation at authoring time;
an old definition cannot revive a reset account when its chunk later loads or
its search index is rebuilt. Explicit new authoring uses the new generation.
Editing a Shelf preserves existing grant generations; only an explicit new
access grant reauthorizes that player after a reset.

New chest shops use the classic ChestShop layout:

```text
Owner
Quantity
B 10:S 5
Item
```

Leave the first line blank to use your own name. A fourth-line `?` identifies
the first nonempty stack in the connected chest; an empty chest can be configured
by right-clicking the sign with the traded item. Numeric legacy item IDs and
metadata, such as `35:14`, resolve through the generated vanilla item registry.
Stable owner UUIDs, exact item components, bundle contents and the chosen container
link live in the sign's persistent world data. Even an adjacent chest stays bound
when its chunk unloads; another nearby chest cannot supply its stock. Ordinary quantity, price and
item-label edits override the old index. True multi-item offers display
`Bundle deal`; a transaction transfers every ingredient of a complete deal.

`/shoprestore` previews the reviewed legacy conversion catalog.
`/shoprestore apply` explicitly converts matching old SignShop listings to
ChestShop and stocks them once. Conversion receipts prevent repeat grants and
reviving a deliberately removed shop. Existing inventory is preserved; catalog
validation caps valuable additions and cheap stock. Missing containers and
unresolved definitions are reported individually. These catalog operations do
not run on ordinary server startup.

Restoration accepts the server console, RCON and captured server operators with
`thestorm.shops.restore`. Operator player accounts and command blocks do not gain
restoration rights from that permission; players need explicit shop admin access.
Saved Citizens bodies are admitted at their authored home when the NPC module
adopts them, so a restarted server applies changed home coordinates as well.

Bank ownership, permissions and Shelf links live on the master container.
Current `[Shelf]` text supplies its filters; a blank filter samples the Shelf
inventory, following MondoChest's original behavior. Deleting the database index
does not discard the bank. For the one-time MondoChest conversion, rewrite its
headers to `[Bank]` and `[Shelf]` and retain the recovered links in world metadata.
The restored MondoChest system has XiguaJerred as its new private custodian.
Its custody parcels cover only the eleven containers and their double-chest
halves. Normal private locks protect access; the surrounding land is not granted.

Stargates keep their owners and options in their signs' world data and rebuild
their gate index from loaded chunks. Their rendered signs use the old
`-Name-`, `>Destination<` and `(Network)` layout; creation still takes name,
destination, network and the optional `A` flag. Public networks are recoverable
from world definitions. Dialing shows the selected destination and neighboring
choices on the sign for players viewing the gate, including on preserved land;
the stored sign remains intact. Private invitations and town membership require their
durable access records; missing access data never makes a gate public.
Archive circle frames retain their original button below and inward from the
sign. Frame discovery recognizes that layout from the surviving button; it
rejects a frame with both competing button layouts. Recovery also reads the
actual controls, so compatible `CIRCLE` world definitions need no hidden layout flag.
An operator-approved public archive gate uses a dedicated server custodian in
world metadata, bound to its original world and sign position. This permits its
sign and portal cells to operate under archive preservation, including active
historical shop holdings. Inventory and building permissions remain private;
rental holdings, recovery freezes and network access checks still apply. Moving
that definition cannot move its preservation authority.
Server-owned gate locations and approved landings remain declared in owned
configuration.

## CraftBook mechanisms

Lift signs and ordinary mechanisms use their existing text and physical blocks;
they do not need a coordinate catalog or a database row. Unsigned player
interactions use the player's land rights. Background machinery uses a recorded
creator or an unambiguous permitted land editor. Every affected cell still
requires permission, and unloaded chunks stay unloaded.
Original logic circuits can also operate within a preserved area held in staff
custody when it has no player editors or underlying claim. This does not grant
player building or inventory access; farm machines still check permissions for
their resources and every affected cell. Ownership, rentals and recovery work
boundaries stop this custody authority.

The following original IC identifiers are recognized on the second sign line:

| IC                       | Behavior                                        |
| ------------------------ | ----------------------------------------------- |
| MC1001                   | Inverter                                        |
| MC3002                   | AND gate over connected inputs                  |
| MC1110 / MC1111          | Wireless transmitter / receiver                 |
| MC1421                   | Clock; powered input pauses it                  |
| MC1219                   | Auto-crafter with recipe samples in a dispenser |
| MC1220                   | Block breaker                                   |
| MC1223                   | Bonemeal terraformer                            |
| MC1229                   | Item sorter                                     |
| MC1234 / MC1235 / MC1239 | Planter / cultivator / harvester                |
| MC1244 / MC1280          | Animal harvester / breeder                      |

The self-trigger suffix belongs outside the brackets, for example
`[MC1111]S`. Clocks always self-trigger and retain their counter in the sign.
Farm machines consume real seeds, tools, buckets, food and bonemeal; they
respect shop reservations and land boundaries. Radius and offset parameters
come from the sign. External WorldGuard region names require their original
definition or an explicit-coordinate rewrite.

`MC1253` needs its named original firework show file. Named `[Area]` mechanisms
likewise need their saved areas. SignShop's Slot, paid Toggle and Jukebox signs
contain only descriptions and prices; their original inventory/device links
must be recovered before a faithful conversion is possible.

Extended native acceptance, outside CI:

```bash
STORM_E2E_WORLD_SIGNS=1 bun --no-install --bun vitest run --config vitest.e2e.config.ts tests/e2e/restoration/world-circuits.e2e.test.ts
```

`NOTICE`): one-life team PvP where attackers arm an enemy team's TNT bomb with
a blaze-powder fuse, defenders defuse it, a nuke in the middle kills everyone
but the team that armed it, and a poison forces long matches to a result. A
last surviving team must defuse its own armed bombs and hostile nukes before
winning. An eliminated planting team can still win when its armed objective
eliminates the final opposition; conflicting simultaneous detonations draw. The
rules are pure (`rwf.domain`); the Paper adapter carries out their effects at
20 Hz and seals the match world so every other module leaves it alone.

Bot movement goes through the roster's body port. Crossing worlds retains the
Citizens NPC and its UUID but despawns and spawns its player body, restoring its
equipment, attributes, vitals and spectator flags after Citizens initializes it.
Callers use the returned player because the old entity is gone. A player-style
cross-world teleport would wait for a client acknowledgement that an NPC cannot
send, leaving it immune to damage. Same-world moves keep the existing body.

Red Warfare uses two worlds, both named in `snd.yml`'s `worlds` section: the
lobby world (`worlds.lobby`, `rwf_lobby`) holds only the lobby, and the map
world (`worlds.maps`, `rwf`) holds the maps. Keeping them apart lets the lobby
be any size without colliding with a map, and lets a map be prepared, previewed
and reverted while players wait. An operator provisions both through
Multiverse, loaded before TheStorm enables; a flat or void world is fine
because the lobby and each map bring their own terrain. A missing world stops
the server, like the world module's worlds. The module never generates terrain
itself, and seals both worlds so every other module leaves them alone.

Each world is a vanilla superflat world with a single air layer and the
`the_void` biome (the same settings the e2e fixture plugin creates), not a
TheStorm `ChunkGenerator`, and neither is listed in `world.yml`. Multiverse
loads its worlds before TheStorm enables, and Bukkit refuses a plugin
generator whose plugin is not enabled yet, so a generator of ours would leave
Multiverse unable to load the world on every boot. `world.yml` lists only the
survival worlds the world module validates and offers to random teleport; the
rwf module already requires and seals its own worlds, and listing them there
would make the world module refuse to start while `rwf` is off.

Configuration and content live under `server/owned/plugins/TheStorm`:

- `snd.yml`: the two worlds, the fallback spectator point, how matches fill
  and start (`minHumans`, `targetCombatants`, `maxCombatants`, the 90 s
  countdown, the 30 s no-humans abort, the 20 s `voteLead` the map vote closes
  before the countdown ends, the 15 s `previewLength` and the 5 s
  `freezeLength`), the ported rule constants pinned to the code, rewards in
  Search and Destroy credits (10 win / 4 lose plus 1 a kill up to 5, scaled by the
  human share down to the 0.6 `botFloor`, the 2-credit AFK penalty, the
  minimum match length; no daily cap), recording, the
  load-test switch and `quarantine`: the maps kept out of the rotation, each
  with its reason (Saigon and Wonderland, whose conversion found a bomb no
  team can reach). Quarantined maps still ship and are verified; no match is
  played on them.
- `snd/kits.yml`: the kits as the operator sees them, each with its play
  `category`, the `icon`
  material and the one to four `summary` lines the kit menu and the lobby's
  alcoves show; it must describe `KitBook` kit for kit or the module refuses
  to start.
- `snd/maps/<id>/map.yml` and `blocks.schem`: a map's teams, spawns, bombs,
  nukes, region and the SHA-256 of its Sponge v3 schematic. The module pastes
  the active map and at most one successor during ordinary play. Candidate
  visits temporarily hold up to three terrains, prepared serially without
  activating bot navigation; selecting a winner evacuates visitors, releases
  the losers and activates the winner's match resources. It repairs terrain
  when the world's blocks stop matching the hash, visiting at most 2,000
  blocks per tick with admission closed meanwhile. `training-yard` is a
  generated 64x16x64 sample; its generator lives in the module's test sources.
- `snd/maps/<id>/nav.sndnav` and `nav.summary.json`: the map's baked navigation
  data for the bots, produced offline by the `rwfmap` tool (see Maps below).
  The summary is committed. The `nav.sndnav` is not: `snd/nav-manifest.json`
  names it by sha256 and it is fetched (see Navigation meshes below).
- `snd/maps/<id>/details.json`: required inventories and literal sign text,
  bound to the terrain hash. Empty maps declare empty lists explicitly.
- `snd/lobby/lobby.yml` and `blocks.schem`: the lobby every player and bot
  waits in before a match, in the lobby world: an authored 178x36x100 build at
  `0,64,0` with its region, spawn, a side per team colour, one kit alcove per
  kit (51 occupied out of 60 slots, with the original 33 alcoves and three
  eight-bay Classic, Ranged and Tactical annex galleries), the rules
  and match-board anchors, the rotation wall with a slot per weekly free kit
  (four), three vote
  podiums (a lodestone to right-click and a display above it), three
  leaderboards (kills, wins, win streak), the watch balcony and the
  schematic's hash, plus its `nav.sndnav` for the bots. It is pasted, verified
  and repaired exactly like a map.

### Maps

Storm-authored maps have deterministic programs and typed metadata in
`tools/maps/authored/`. From this package, render and lint a candidate before
exporting its terrain:

```bash
bun run maps:author --id copperworks --iteration review
bun run maps:author --id copperworks --iteration accepted --export
bun run maps:author-lobby --iteration review
bun run maps:author-lobby --iteration accepted --export
mise exec -- gradle -p plugin :rwfmap:installDist
bun run maps:integrate-content
```

The map and lobby authoring commands write contact sheets, hero/interior
views and lint evidence under `.cache/`. The lobby program preserves its
original courtyard and adds an annex through two declared doorways.
`maps:integrate-content` runs `tools/maps/content/integrate-content.ts`, using
the authored import descriptions in `tools/maps/content/descriptions.json`.
It strips legacy `[Buy]` shop signs from both sign faces,
matching text without case or legacy colour codes while preserving other
signs and original archives. It binds details to the updated terrain, bakes
changed navigation, verifies every installed map and updates source/training
scenario hashes. Retained `removed-shops.json` files record the removed sign
payloads. Commit terrain, metadata, details, navigation and scenarios together;
offline verification still requires real-server traversal acceptance.
To bind a focused map repair, pass repeated `--map <id>` arguments to
`maps:integrate-content`. Every installed map is still verified, while shop
removal, scenario writes and registry updates apply only to the selected maps.
Unknown or repeated map IDs are refused before any content is changed.

A map is authored in a build world and exported with WorldEdit
(`//schem save <id>` as a Sponge v3 schematic, terrain only: block entities and
entities are refused), copied to `snd/maps/<id>/blocks.schem`, and described
in `map.yml` (teams, spawns, bombs, nukes, region and the schematic's hash,
which `rwfmap` reports when it disagrees). `mise exec -- gradle bakeRwfMaps`
then runs `plugin/tools/rwfmap` over every map folder: it classifies each
palette entry with a curated block-state table (`BlockTable`; an unknown state
fails the bake and must be added to the table, never guessed), bakes the nav
graph, regions, cover, chokepoints and routes with `rwfbots`' `MapBaker`, and
writes `nav.sndnav` plus a `nav.summary.json` of counts for diff review. The
artifact carries the schematic's `blocksSha256`, so `rwfbots` refuses it when
the world's blocks change. Every bake ends by recording the new files in
`snd/nav-manifest.json`. Publish them, then commit metadata, terrain, details,
summary and manifest together (see Navigation meshes below).
`mise exec -- gradle verifyRwfMaps` re-bakes every map in memory and fails
if a shipped `nav.sndnav` or summary differs
byte for byte; the bake is deterministic, so a diff means the map, the block
table or the baker changed and the artifacts must be rebaked. A bake that
`NavArtifact.validate()` rejects (a spawn inside a wall, a bomb no spawn can
reach) fails too; fix the map, not the tool. Navigation format 3, generator 5
and movement model 4 use server ticks for travel costs and health points for
fall damage. Directed edges include climbing, surface and submerged swimming,
ordinary wooden doors, jump-up steps, and sprint jumps with certified run-up
and flight clearance. Compressed water intervals preserve intermediate depths
without storing a graph node for every submerged block. A cobweb is passable
but slow: a step with one at either end, at feet or head height, or in the
column a drop falls through costs four times as long, so routes go round one
when the way round is short. Nodes retain actual
half-block standing heights and exact climbable-cell metadata. A climb edge
alone does not certify that the body's feet touch a ladder or vine. A body
already running up a sprint jump's line joins its run-up where it is, closing a
small cross-track by pure pursuit; only side, stalled or overshooting approaches
walk back to the measured run-up start. The planner prices a leap from the
body's own node where the body will be when the plan reaches it, so a body is
never handed a leap it has just run past, and a leap the body is already running
up the line of costs no setup, so it is planned before the takeoff node. Prepared run-ups survive replans that
keep their launch on the route, whatever the route's goal;
takeoff rechecks position, momentum, health and expiring protection. Routes account for
cumulative fall damage, actual movement and protection capabilities, effect
expiry, available healing, known enemy exposure and bomb deadlines. Water
breaks a fall only where the landing cell and the eight around it are
submerged: a body dropping into a one-block irrigation hole lands on its rim,
above the water's surface. Away from a lit fuse, a route spends at most 4 health
on falls when a way down that does takes at most 80 walked blocks longer; a fuse
to beat spends what the health budget allows, which never includes a fall the
bot would not survive. A successful bake proves graph connectivity; native movement must also be checked
in the pinned Paper/Citizens runtime.
Between authored jumps, a sprinting body with the technique for it sprint-jumps
along a straight, level run of at least six blocks, with no fight on its hands
and no enemy in sight within sixteen blocks. A hop launches with a player's
inputs: the speed the body carries, its sprint input and the boost, then
unclamped air input in flight. That is about a quarter faster than sprinting;
the motor's ordinary steering stops at sprint speed, so a hop made with it
gained nothing. The hop's corridor must be baked standable ground with headroom
along its line and no opening within the drift a replan could steer it. A wall
beside it is safe; a fence or a single block the body could land on is not.
Runtime exposure, congestion and personality penalties are traversal-time
densities: each leg integrates its endpoint values over its actual duration.
This keeps compressed jumps and water intervals from receiving an artificial
discount merely because they contain fewer graph nodes. These discretionary
costs do not advance physical arrival, protection-expiry or damage clocks.
Distance fields store lossless float-bit deltas in byte planes before
compression. The artifact declares this encoding explicitly; unknown encodings
and invalid distances fail decoding. Positive infinity represents unreachable
nodes. The voxel grid also records slow terrain, including cobwebs, so bomb
approaches and defensive positions prefer reachable clear cells with a bounded
penalty rather than sending defenders arbitrarily far away. Ordinary
team slots avoid standing in webs when a suitable alternative exists.
`rwfmap upgrade-model3 <privateMapDir>` explicitly migrates a format-2,
generator-3, model-3 artifact in a private map copy. It requires the declared
distance encoding and matching original terrain, classification, sites and
legacy summary. It preserves the existing grid and graph prefixes and the seven
other analysis sections byte for byte, adds authoritative slow-terrain and
climbable-node bitsets, and verifies the result with the current strict decoder.
It refuses a legacy bomb approach or formation in slow terrain; use a full bake
for those maps so their interaction points and routes are recomputed. It writes only that
copy's navigation artifact and summary. Validate the complete candidate catalog
before copying artifacts into owned content. Rebuild the lobby with
`bake-lobby` and `verify-lobby`. Ordinary runtime loading rejects the older
model; use a full bake for other source versions, including format 2 with
generator 4 and model 4.
Walk-off drops extend to the first landing within the authored map's vertical
bounds. Sprint-jump certification separately bounds descents to sixteen blocks
and simulated flight to eighty ticks; an uncertified jump does not become a
route edge merely because its landing is survivable.
Run the deterministic rebake verification locally with the applicable extended
Minecraft checks. CI's unit suite decodes the committed artifacts and checks
their metadata and structural contracts.

After building `:rwfmap:installDist`, run
`plugin/tools/rwfmap/build/install/rwfmap/bin/rwfmap verify-health <mapDir>`
for an independent cumulative-damage admission check. It binds the saved
artifact to the authored terrain, map identity, spawns and bomb sites, then
checks every spawn against every selected fuse-worker position. Its JSON
report gives each position's minimum fall damage within a nineteen-point
budget; `-1` means no route fits. A nonzero exit rejects any unsafe selected
position. This check assumes ordinary twenty-point health without healing
or temporary protection; runtime routing additionally uses the fighter's
actual capabilities and effects. Run it across the admitted catalog locally,
alongside deterministic rebake verification.

Legacy Red Warfare ZIPs can be converted without modifying the originals:

```bash
bun run maps:import --source "$HOME/Downloads/Search and Destroy" --output .cache/rwf-map-import/batch-a
bun run maps:details --import .cache/rwf-map-import/batch-a --output .cache/rwf-map-details/batch-a
bun run maps:bake --import .cache/rwf-map-import/batch-a --details .cache/rwf-map-details/batch-a --output .cache/rwf-map-bake/batch-a
bun run maps:stage --bake .cache/rwf-map-bake/batch-a --details .cache/rwf-map-details/batch-a --output .cache/rwf-map-admission/batch-a
bun run maps:close-starts --maps .cache/rwf-map-admission/batch-a/maps --output .cache/rwf-close-starts/batch-a
bun run maps:verify-close-starts --maps .cache/rwf-close-starts/batch-a/maps --output .cache/rwf-close-starts-native/batch-a
bun run maps:verify-navigation --output .cache/rwf-map-navigation/batch-a
bun run maps:verify-runtime --maps .cache/rwf-map-admission/batch-a/maps --output .cache/rwf-map-runtime/batch-a --rotations 3
```

Output directories must be new. Import preserves each ZIP and its SHA-256,
extracts only safe archive paths, migrates its world in pinned Paper, and
exports terrain with stable, nonoverlapping coordinates. `--map <id>` selects
an archive for a retry while retaining the complete original ordering.
The bake command accepts repeated `--import` arguments to combine disjoint
conversion batches from that same ordering. It freezes its producer inputs,
writes a full-terrain duel scenario, then bakes and freshly verifies each
navigation artifact. Missing exports and failed maps fail the aggregate
command and remain visible in `results.json`; successful maps remain available
for inspection. Neither command installs content into the owned server tree.
`maps:stage` assembles a private catalog with Training Yard, freshly verifies
terrain, navigation and payloads, and writes matching duel scenarios. Use
`--extra <folder>` for an independently repaired and baked original, and
`--quarantine <id>` only for an unrepaired map that failed the offline bake.
Unresolved maps and missing payload exports stop staging.

`maps:close-starts` authors private close-combat candidates from the full original
terrain. It freshly bakes navigation and deterministically selects two positions
4–16 blocks apart, facing each other on the same floor height. Each position
needs a flat 3×3 patch with two blocks of actual air, a supported walking corridor,
a clear eye-level sightline and short paths between them in both directions.
Training directly places the duel roster at these authored positions, so the
arena does not need to connect back to each ordinary source spawn. Both positions
must remain on the complete original terrain. Exact schematic states exclude
partial floors and special movement surfaces that coarse navigation shapes could misclassify.
The output preserves original metadata, terrain, loot, signs and navigation;
only the private duel scenario changes. Every failure remains in `results.json`
and makes the catalog command fail. Native Paper proofs bind the exact starts
and terrain hash. The reviewed scenarios live in the training-only
`tools/learning/maps/training-scenarios.json` catalog and are copied only into
disposable training servers. The neutral map registry and ordinary server
rotation remain unchanged.

`maps:verify-close-starts` checks those candidates in disposable pinned Paper
using the production Citizens motor. It checks native floor height, player-sized
clearance and sightlines, then walks a round trip from each start without editing
terrain. It selects each requested map once through `/snd admin setmap`, waits
for its resources, and starts a showcase while the fixture checks the two-map
cache bound. Each case stops and waits for an empty successor lobby before the
next selection. Repeated `--map <id>` selects a diagnostic subset of at least
three maps; omit it to request the whole candidate catalog. Retained reports bind
each result to its terrain hash and exact positions, and include physics samples,
producer hashes and server logs. Geometry and traversal evidence do not establish
bot quality or human gameplay acceptance.

Legacy import resolves fence, pane, iron bar and wall connections, stair corners
and gates against the complete exported schematic using the pinned Paper
server's native shape rules and loaded block tags. It preserves material,
orientation, waterlogging and other authored properties, and runs no world
physics or fluid ticks. Runtime pastes and repairs retain those resolved states.
`bun run maps:connect --output <new-directory>` audits existing legacy imports
in a disposable server, runs native regression cases and verifies that a second
conversion changes nothing. Add `--install` to replace the imported schematics,
rebind payload and scenario hashes, and rebake and verify their navigation.
Explicit shapes in repository-authored maps remain under their build programs.

The schematic contains terrain only. The converter also exports inventories
through Paper's versioned item API and both sign faces as literal visible text,
including color, glow and wax. Sign actions, command blocks' commands, entities
and other block-entity payloads are omitted. The source archive and migrated
world remain intact. `maps:details` can re-export this payload from existing
conversion batches, one disposable Paper owner at a time. Its checksummed
provenance states the preservation policy. `rwfmap verify-details <folder>`
checks positions, materials and terrain binding before runtime admission.
Runtime restoration decodes inventory payloads on the bounded compute pool.
Main-thread writes apply at most eight details per batch, with a 64 KiB encoded
inventory budget; a larger permitted inventory receives its own batch. Each
batch rechecks map ownership before accessing world state.
Metadata repairs use `maps:import --repairs <file>` with the exact original ZIP
hash and cannot overwrite valid source metadata.

`maps:verify-navigation` uses real Citizens bodies in a disposable Paper server
to check opening a door, respecting a denied interaction, ladder climbing,
jumping a gap and swimming to shore. It captures physics and server logs,
then removes its server. This fixture validates movement primitives; it does
not certify every route on an imported map.

`maps:calibrate-traversal --output <new-directory> --repetitions 3` measures
the production Citizens motor on disposable walk, jump, climb, water and drop
courses. Add `--driver graph` to bake and round-trip each course's navigation
artifact, then drive its production planner, reflex and motor together.
Build `:dist:shadowJar`, `:dist:fixturesJar` and `:rwfmap:installDist` first.
The runner freezes its producers, validates the shared scenario contract
and retains every trial, including failures. Per-tick observations include
position, velocity, grounded/fluid state, health and actual damage. Controlled
water trials reset to the same submerged start after skin setup; holding depth
must remain controlled for forty ticks. These measurements inform navigation
assets; reaching a course endpoint does not certify an imported map route or
server capacity. Keep this extended native check outside CI.

`maps:verify-health-native --output <new-directory>` checks real joined-member
health and movement capabilities in a disposable Training Yard match. Its
automated network client walks reversible drop courses; the fixture never
injects damage. It captures production snapshots and native FALL events,
samples health after vanilla damage applies, and binds each risk prediction
to the original member, kit and attempt. Cases cover ordinary health,
Juggernaut's thirty-point maximum and sprint restriction, cumulative damage,
water landings and protection expiry. Use repeated `--scenario <id>` arguments
to select cases. These controlled diagnostics supply neither human
demonstrations nor proof of autonomous route choice. Build the same three
artifacts as the traversal runner and keep this extended check outside CI.
The diagnostic waits for the real body to become vulnerable after a world
transfer. It records that transition without changing protection, and keeps
requiring vulnerability throughout the trial. Passive healing observations
include the native cause, actual health change, nutrition and world difficulty.
The controlled cases temporarily use Hard difficulty, food level seven and
zero saturation to isolate cumulative damage from peaceful and satiated
regeneration. They record the setup and restore the original difficulty and
nutrition on completion or failure, without changing health or healing rules.

`maps:verify-authored-combat-native --output <new-directory>` checks an original
authored NPC against an automated player entering with `/snd join`. Build the
same three artifacts first. The runner stages a private Trooper-only experience
before the first ballot, waits for both original bodies and ordinary spawn
protection expiry, and observes actual melee events and retained player health
loss. It never commands the NPC's attacks or injects damage. A separate native
spectator records the encounter outside the two-fighter roster. The fixture
journals and restores private Hard difficulty; failures retain partial event
observations and actual body state. This extended diagnostic supplies neither
human demonstrations nor evidence for a larger lobby cap.
The runner selects Hard through the ordinary host menu before the match locks.
Its receipt binds frozen host settings and the bot's actual combat parameters
separately from the declared experience profile.

`bun tools/maps/pursuit.ts --output .cache/rwf-pursuit/batch-a` checks the
production planner, reflex and Citizens motor together in a small disposable
arena. Build `:dist:shadowJar` and `:dist:fixturesJar` first. A visible target
stands behind glass; the pursuer must take the doorway and regain sword
contact. The runner saves positions, controller outcomes and a native-client
video, then stops its observer and server. Attack commands are observed rather
than applied, so this proves pursuit traversal and does not certify player
damage or match capacity. Keep this extended check outside CI.

At startup, map metadata is loaded for the rotation. Terrain and navigation
are loaded asynchronously for the first map and at most one successor;
the lobby remains available throughout. Chunk loading, pasting and snapshots
are batched, and advancing releases the previous map's tickets and artifacts.
Admission waits for preparation rather than blocking the main thread.
An ordinary single-map reset verifies and repairs terrain before reopening the
lobby. Permanent plugin shutdown instead restores tracked craters and player
snapshots, clears bombs and releases bots and map resources without starting
verification or opening another match; pending lobby flag callbacks cannot
reopen admission after shutdown begins.
`maps:verify-runtime` observes these production cache ports while ordinary
eight-bot showcases rotate. It compares restored item slots and metadata and
every sign face with the source payload, checks the two-map resource bound,
waits for inactive chunks to unload, and records heap and tick measurements.
Heap samples retain used, committed and maximum bytes from the same JVM memory
observation; the report includes the peak committed heap as well as peak use.
The report and server log describe that disposable runtime; production
installation still requires the published candidate and GitOps release.
The catalog must contain at least three maps to prove that startup leaves
content unloaded. Repeated `--require-map <id>` arguments require ordinary
rotation to visit selected maps, up to twelve transitions; use this for the
largest maps and maps with more than two teams.
Repeated `--visit-map <id>` arguments instead select an explicit sequence through
the ordinary admin map command and preparation handshake. The sequence must
cover every required map and contain at least `--rotations` entries, up to
twelve. Every selected map must actually become live; every required map must
also retire. For example, visit Warlords, Tropicals, Training Yard and Tropicals
again to observe both large maps together and then release each map at least
once. Omitting this option retains ordinary randomized rotation.
Terrain fingerprints stream the original canonical bytes through a bounded
buffer and reuse exact snapshot palette lookups, avoiding terrain-sized hash
buffers while retaining the same content verification.

The lobby is authored like a map: build it in a build world, export
`blocks.schem` with WorldEdit and describe its places in `lobby.yml`.
`mise exec -- gradle bakeRwfLobby` refuses to go further until `lobby.yml`
declares the schematic's hash, then bakes the lobby's nav files with its places
(spawn, sides, alcoves, podium and rotation stands, balcony) as sites and no
bombs. `verifyRwfLobby` (run by `verifyRwfMaps`, so by `check`) fails when the
hash disagrees, a stand is not standable, a kit in `KitBook.ALL` has no alcove
(or the alcoves show any other kit), the rotation wall does not have one slot
per weekly free kit, a team colour has no side, any place cannot be reached from the spawn, or the nav files are
not what a fresh bake produces. Rebake, publish the mesh, and commit
`lobby.yml`, `blocks.schem`, `nav.summary.json` and `snd/nav-manifest.json`
together. The
MockBukkit suites paste a small test lobby
(`modules/snd/src/test/resources/fixtures/lobby`), because MockBukkit cannot
make block data for the build's walls, panes and lanterns.

Commands: `/snd join` (joining a match already under way watches it until the
next lobby opens; someone who left the match under way goes back to their team
as a dead spectator instead), `/snd leave`, `/snd restart` (behind
`the-storm-snd-restart-enabled`: once no human is left fighting, a fallen
member or a watcher stops the match and everyone out of it joins the next
lobby), `/snd kit <id>`, `/snd kits` (the kit menu), `/snd buy
<kit>`, `/snd rotation`, `/snd credits`, `/snd who`, `/snd size`,
`/snd maps` (candidate descriptions, visits and voting), `/snd visit <map>`,
`/snd return`, `/snd vote <map>`, `/snd time`, `/snd teamchat`, `/snd stats [player]`,
`/snd top <stat>`, `/snd history`, `/suicide`, `/snd spectate`,
`/snd spectate next|previous` and `/snd goto <player>`
(`thestorm.rwf.spectate`, granted by default), and
for `thestorm.rwf.admin`: `/snd admin status` (including the match features
read from the flags), `/snd admin start|stop|forcestop|skip`,
`/snd admin extend <seconds>`, `/snd admin setmap <map>`,
`/snd admin team <player> <team>`, `/snd admin forcekit <player> <kit>`,
`/snd admin quarantine <map>` and `/snd admin unquarantine <map>` (kept in the
`snd_map_quarantine` table across restarts; `snd.yml` stays the repository's record),
`/snd admin repair` (re-verifies the lobby and the current map between
matches, re-pasting whatever differs), `/snd admin loadtest <n>` (only when
`loadtest.enabled`) and `/snd admin showcase [count]`. Lobbies, starts and
results with humans are announced server-wide with a `/snd join` button (see
[game announcements](#game-announcements)). Joining snapshots a player's belongings
through the shared crash-safe snapshot machinery and restores them on leave,
death, disconnect or the next login. A player may join again straight after a
match; see the arena section for how the restore is confirmed.

### Navigation meshes

The baked `nav.sndnav` files are not in Git. They are deterministic build
output, 386 MB across the lobby and 44 maps, so Git tracks
`server/owned/plugins/TheStorm/snd/nav-manifest.json` instead: one entry per
file with its path below `rwf/`, its `sha256` and its `bytes`. Each file is
stored once in the `public-sjer-red` bucket and served at
`<baseUrl>/<sha256>.sndnav`
(`https://public.sjer.red/the-storm/nav/sha256/<sha256>.sndnav`). The object
keeps the `.sndnav` suffix because the public site redirects any path without
a dot to a directory and never serves it. The wiki page
`packages/docs/wiki/src/content/docs/explanation/large-assets-outside-git.md`
explains the rule and why Git LFS was not chosen.

Fetching is automatic wherever the files are read:

| Consumer                                                                 | How the meshes arrive                                                                      |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| `:rwfmap:test`, `:sndbots:test`, `simulationTest`, `verifyRwfMaps`       | depend on `:rwfmap:fetchRwfNavs`                                                           |
| `:dist:runServer`                                                        | `prepareRunServerContent` depends on `:rwfmap:fetchRwfNavs`                                |
| Server image (`server/Dockerfile`)                                       | the `fetch` stage runs `server/fetch.sh nav`; the `smoke` stage checks every mesh          |
| `tests/e2e` harness, `tools/maps`, `tools/learning`, `storm-dev` sandbox | check the checkout against the manifest and run the fetch when a mesh is absent or differs |

```bash
bun run maps:fetch-nav      # mise exec -- gradle -p plugin :rwfmap:fetchRwfNavs
```

`rwfmap fetch` leaves a file alone when it already holds the manifest's bytes.
Otherwise it replaces it from `~/.cache/the-storm/nav/sha256/`, one cache for
every checkout, downloading into it first when the object is not there. The
cache follows `XDG_CACHE_HOME` when that is set, which is how CI keeps it on
its persistent tool-cache volume; `THE_STORM_NAV_CACHE` names a directory
outright. The copy into the
checkout shares the cache's disk blocks on APFS, Btrfs and XFS. A stale mesh
left by another branch is replaced the same way.

Every byte is checked against the manifest's sha256 and size. Nothing falls
back: an object the bucket does not serve, one whose bytes differ, or a cache
entry that does not hold its own name's bytes fails the fetch and names the
file. In CI that fails the Gradle test step, and in the image build it fails
the `fetch` stage.

After changing a map's or the lobby's terrain or metadata:

1. Bake: `mise exec -- gradle bakeRwfMaps` (or one `bakeRwfMap<Id>`, or
   `bakeRwfLobby`). Each bake then records the sha256 and size of the one
   mesh it wrote in `nav-manifest.json` (`writeRwfNavManifest<Id>`), and no
   other entry: a stale `nav.sndnav` left by another branch is replaced by the
   next fetch, never promoted into the manifest.
2. Publish: `bun run maps:publish-nav`. It uploads each new mesh under its
   sha256 with the `seaweedfs` AWS profile, then downloads every mesh the
   manifest names from the public URL and compares its bytes. Objects are
   immutable; a key that already holds other bytes stops the run.
3. Commit `nav-manifest.json` with the map's other files, only after the
   publish passed. `ShippedMapsTest` fails when a mesh on disk is not the one
   the manifest names, and a manifest whose objects were never published fails
   the fetch on the first machine that does not already have the files.

`bun run maps:connect --install` records the meshes it installs the same way;
publish before committing.

### Match experience

A match moves through `Lobby`, `Countdown`, `Preparing` (only while the chosen
map is still loading), `Preview`, `Freeze`, `Live`, `Ended` and `Resetting`.
The [Red Warfare feature flags reference](../docs/wiki/src/content/docs/reference/red-warfare-feature-flags.md)
owns the gameplay gates, environment values, targeting and refresh boundaries.
`FlagsSndFeatures` supplies the immutable feature snapshot used by `MatchRunner`.

With match flow and candidate visits enabled, up to three candidate terrains
prepare serially before a 90-second voting opportunity. Members independently
fly over candidates with /snd visit, switch maps or return; selection then
activates the winning map's resources before bot arrivals and the selected
preview. The host settings gate gives the first admitted human a comparator
in hotbar slot 7. Members can also open that menu with `/snd options`; only
the host can edit it. Auto fills the map target, Off disables bots, or a fixed
count requests bots around admitted humans. The comparator cycles five
difficulty tiers, Easy, Normal, Hard, Expert and Master, and a new lobby starts
at Hard. Each tier is a skill band: a bot's drawn skill and every competence
lever its personality offsets move stay inside the band, so personalities vary
within a tier but never fall out of it. `/snd admin status`, the lobby's bot
status line and the `bot_difficulty` property of `rwf_match_completed` name
the tier the round's bots were drafted at (`none` when no host tier applied).
Settings lock at vote close; later edits apply next round.

With the `the-storm-snd-bot-cheats-enabled` flag on as well, the host menu has
a Bot cheats submenu of four independent toggles on top of the tier.
Bots on teams with no human cheat; when every team has a human, every bot
does. Superhuman reflexes move each competence lever past its human-like best
toward its `cheatLimit` in `sndbots.yml` (50 ms reaction, 0.05° aim error,
180°/tick turning, 20 cps, 96-block awareness, 0.01 temperature, perfect
prediction, coordination and technique), keeping the tier's order. Wallhacks
place every enemy human within the awareness radius exactly, through walls and
behind the bot; the bot sees (and fights) only those a real line reaches, and
melee and bow checks are unchanged. Stat buffs (`cheats.statBuffs`) scale a
cheating bot's weapon hits by 1.5 and the damage it takes by 0.6, move it as
fast as Speed I moves a player, and bring its bow to full draw in 14 ticks
instead of 20. Bot bodies are Citizens NPCs with no client connection, so Grim
never checks them. No human helpers stops the bots on the humans' own teams
from supporting or escorting them and turns bonding off for the match (no
lever boost, no perks, no bond progress). Cheats lock at vote close with the
other settings, reset when the lobby empties, are announced to the humans when
the round goes live, show in `/snd admin status`, and travel in
`rwf_match_completed` as `bot_cheats`, the sorted comma-joined cheat keys
(empty when none). A match played with cheating bots does not update the
personalities' ratings.

Kills and assists use Red Warfare's responsibility shares: the damage log
keeps each hit until the victim is back
to full health and 10 seconds have passed; the killer gets a whole kill, and
each other attacker their share towards their killstreak, counted as an assist
between 0.1 and 1. Bomb victims get no death message, as in the original.

Host ownership transfers to the oldest remaining human. Preferences carry into
consecutive rounds and reset when no humans remain. Candidate visits and the
selected-map preview clear temporary flight before normal play; the shared
snapshot keeper restores the player's original game mode, flight permissions,
flight speed and native hit-immunity limit on exit or crash recovery.

What every match looks like, whatever the flags, follows the original:

- The lobby wants 4 players (`minPlayers`) before counting down, one fewer for
  every 15 s it waits (`relaxEvery`), never under 2 (`absoluteMinPlayers`), as
  `LobbyManager#getMinPlayers` had it. Bots count: once `minHumans` humans are
  in and the map is loaded, drafted bots walk in over those 15 s.
- The sidebar is the original's: "Red Warfare" with the map, players and
  countdown before the start; "Teams" during the match, only teams with
  someone alive, most alive first, each with "N alive" and its bomb ("Bomb is
  Safe", "Bomb N" or the defuse bar), then the nukes. Bomb holograms read
  "Red Team's Bomb", "Unarmed nuke" or "Exploding in N". Broadcasts use the
  original's wording and colours; `/snd time` during the match answers as the
  original's `/time` did.
- Everyone sees each fighter wearing their team's block (TNT, diamond ore,
  leaves, obsidian, gold) as a per-viewer hat, and each fighter carries the
  team chestplate in slot 8. Eating a steak plays the original's eat sound.
- The dead get the spectator compass, the kit layout star once kits have
  layouts, and "Join next game", which queues them for the next lobby. With
  `the-storm-snd-restart-enabled` on, a fallen human also holds "Start new
  match" in slot 7 while no human is left fighting; it runs `/snd restart`,
  appears and goes as the last living human dies, leaves or comes back, and
  cannot be dropped or moved. Watchers cannot use items in spectator mode, so
  they are sent a clickable line instead. A fallen member's `/snd join` points
  to it. `noHumansAbort` still stops a match nobody is in.
- At the end everyone still fighting takes off and flies, and fireworks in the
  winners' colour go off around them every half second.
- Nothing hurts before the match goes live, the void included: anyone who drops
  8 blocks below the lobby or the map is put back at the lobby spawn, their
  start while frozen, or the map's spectator point (previewing, dead, watching
  or after the end).

Humans' kit picks, map votes and finished matches go to analytics through core
analytics as `rwf_kit_selected`, `rwf_map_vote` and `rwf_match_completed`;
`SndAnalytics` also carries the `rwf_killstreak_used` and `rwf_kit_purchased`
hooks the killstreaks and kit shop call. Bots send nothing. Recordings get a
row for each potion effect a fighter gains, and `MatchRunner.MatchHooks` is how
abilities (counted towards `ability_uses`), killstreaks and placed barricades or
banners reach the recording.

Statistics (migration `V3__match_stats.sql`) are written in the transaction
that records the match: the match's seed, duration, end reason, ballot and map
hash; each human's assists, damage dealt and taken, arms, defuses, explosions,
shots fired and hit, steaks, time alive and kit switches; the `snd_match_event`
log; lifetime `snd_player_stats` and per-kit `snd_player_kit_stats` totals;
and `snd_player_prefs` (last kit, team chat default, and the kit layouts the
kit module saves). Rows written before V3
leave the new columns empty.

On a live map the border is Red Warfare's square: it bounds the columns (X and
Z) only. A fighter outside it takes 2 damage a second through armor and is told
`You cannot explore the border!`; climbing above the map is allowed. A fighter
more than 8 blocks below the map's lowest block dies in the void. The kill goes
to whoever last hit them on the way down (`VOID_PUSHED` or `VOID_SHOT`), or to
nobody. A bomb's victims have no attacker. Their kill goes to the last member
who hurt them, while that hit still counts: until the victim is back to full
health and 10 seconds have passed, as the original's combat log did. The
Rewind kit's Time Machine samples and trims its trail every tick and records
only spots the original's safe-teleport check accepts. It lands the player
facing the way they faced there, and its recharge shows on the experience bar.

### Kits

`domain/kit/KitBook.java` holds all 51 kits: the previous 33 (22 Red Warfare
originals and 11 Storm kits) plus six Classic, six Ranged and six Tactical
kits. `KITS.md` in
the module is the per-kit reference (items, prices, tiers, every ability's
numbers and the deviations from the original). Abilities are pure classes
under `domain/ability/kits`, registered in `AbilityBook`; the match feeds them
its events (hits, hurts, deaths, ticks with each fighter's motion and the
map's ground, kit-item uses) and carries out what they answer as
`MatchEffect.Ability` effects through `KitPowers`, `KitWorld` and their
listeners. Every kit's state lives in the match this way, the Rewind kit's
Time Machine trail and cooldown included (`kits/Rewind.java`): a tick's
`Ground` re-reads whether each kept spot is still a safe landing.

`FlagsPlayerFlag` supplies the player gate used by `Armory`, `StreakPicker`
and `Killstreaks`; their declarations and cache behavior are in the feature
flags reference above.

Open the reward selector from the kit menu or `/snd killstreaks`. The command
`/snd killstreaks compass wolves iron-golem` saves the same three-reward
selection directly. Selection is open for the same pregame phases as kits;
the default is compass, supply crate and iron golem. Choose three distinct
thresholds: compass at 2 kills, crate or wolves at 4, golem at 8, napalm at 11.
Each selected reward is earned once per life, including assist shares. A
crate and wolves cannot share a loadout because both cost four kills.
Preferences are saved through the asynchronous `StreakStore` in
`snd_streak_prefs` (migration V6), then loaded before admission. An absent row
means the defined default; a corrupt row fails admission explicitly. A save
that finishes after the round starts applies to the next round. Death clears
streak progress while preserving kill and assist totals; late credit updates
those totals without earning rewards for the dead life. Summons share their
owner's team, spare allied players and summons, and retain owner attribution
when attacking human or NPC enemies.

- Six kits are free; the rest are bought once with Search and Destroy credits through
  `app/shop/KitShop`. A purchase is a pending `snd_kit_purchase` row before the
  ledger moves credits and a granted one after, so a crash between the two is
  settled on the next start; ownership lives in `snd_kit_owned` (migration
  `V4__kit_shop.sql`). Both tables are reset by a world restore, like the
  economy.
- The kit browser retains its page, category, access filter and sorting choice
  while navigating or returning from a purchase/layout editor. Pages show up
  to 36 kits; access filters distinguish available, owned and weekly rotation
  kits, and sorting supports catalog order, name, price and tier.
- `KitRotation` derives each ISO week's four free kits from a fixed seed; the
  lobby board and `/snd rotation` show them.
- A right-click on a kit in the menu opens the layout editor; closing it saves
  the layout to `snd_player_prefs.kit_layouts`, and every equip follows it.
  On joining, a member who has not picked yet is given their `last_kit` when
  they may still pick it.
- Scoreboards are per viewing team, plus a copy for Medics that shows
  everyone's health under their name. An enemy Ghost or Wraith is on a hidden
  team, an enemy Spy on a team of its own in the viewer's colour (not the
  viewer's own team, whose no-friendly-fire rule would make the Spy
  unhittable), and a dressed Skinner hidden with its worn name drawn above it
  for the enemy only. The tab list orders entries by team name, then player
  name, so the viewer's members and the Spies wearing their colours sit on
  numbered teams in name order (`rwf_blue`, `rwf_blue_001`, ...) and a Spy is
  listed where its name falls among them.
- Teams are dealt with Medics spread evenly first (`KitBook.SPREAD_EVENLY`).

Bots know every kit (`rwfbots` `Kit`). Their hotbar is read from rwf's own
layout (`KitHotbar`), and `KitPlay` decides when to use a kit item from what a
bot can fairly see: a Medic waves its wand by a hurt ally, an Explosive fires
RPGs at range and grenades up close, Demolitions and Teleporter set theirs down
once they arrive with nobody in sight, a Teleporter's remote puts a pad under
its farthest teammate when no enemy is near, a Sacrificial bonds the nearest
ally it touches and snips its bonds when low, Spotter and Bannerman use theirs
on an enemy in view, Engineer and Decoy theirs when hurt, and a Grappler hooks
toward a far waypoint. Kits whose moment takes judgement have their own
classes. A Smokescreen smokes when it is hurt in sight of an enemy, when it
works a fuse (defusing too) while an enemy watches from beyond sword reach, or
when it is outnumbered (`SmokeCover`). A Tactician sounds its horn before a
fight, never during one: two teammates are within reach, no enemy is near,
and an enemy is in view or the team is at a bomb. The body comes to rest
before the windup starts (`RallyHorn`, `BodyDriver`). A Ninja or Ghost
pearls onto its own path, or onto ground short of the enemy, to close on an
archer, a runner or a distant enemy, or to escape when hurt. Each throw is
followed through the voxels with its stray and goes only onto solid ground
with room to stand (`PearlThrow`, `PearlFlight`). A Windrunner or Maceguard
uses a wind charge to escape when hurt or to knock an enemy over a drop. A
Windrunner also uses one to shove a swordsman back to bow range, and a
Maceguard to launch over an enemy or leap at one. Each flight is checked for
floor and headroom first (`WindCharge`, `Footing`). These moments wait a
skill-scaled reaction (`KitTiming`), and a spent or cooling item drops out of
the usable loadout (`PaperLoadouts`). Kits whose power is in how they move have it in the
body (`Kit.Body`): a Dwarf sneaks whenever it waits with no enemy in sight, and
an Inertia sprints straight at its target instead of strafing until it is in
reach. The use goes through `BotActions.useKit` and becomes the same ability
input a player's click does (`BotKitUses`). The think step has a per-kit hook
too (`KitTactics`): small leans on the option scores toward what each kit is
for (a Sapper toward defusing, a Saboteur toward arming, kits that leave
something behind or grow while waiting toward holding a slot, stealth kits
toward hunting, the Medic and Sacrificial away from engaging), never as large
as the margin an urgent option needs. `sndbots.yml` allows every
kit, and the match narrows the draft to the first four kits unless the full
list is on for someone present (`MatchView.kitsOnOffer`).

Bots use the map as players do. A body opens a wooden door in its way and,
while breaking contact (retreating, falling back to heal, backing off), pulls
shut the one it has just come through when an enemy follows and no teammate
does (`DoorShut`); both clicks go through the ordinary interaction event, so a
rule can deny them and `DoorVisibility` updates the bots' sight of the door.
Iron doors, trapdoors and fence gates are left alone. Ranged bots value height
(`HighGround`): cover is scored one block nearer for each block it stands
above the enemy it hides from, up to four, while that enemy is within the
bot's band and a step from the cover has a line to it; and an archer chased by
a sword runs up a nearby ladder or ledge the sword must climb after it and,
once above it, shoots instead of backing off. Swords take the nearest cover
and retreat on the flat.

Crossbows, tridents, spears and maces use native item completion, including
finite ammunition, Multishot/Piercing, Loyalty return, tipped effects and mace
smash callbacks. The adapter rewrites native damage once through RWF's damage
rules while retaining the server's successful-hit path. The match owns its
hit window independently of vanilla `noDamageTicks`; legacy sword/axe timing
and native modern-weapon cooldowns remain distinct. Native operation signatures
are linked against pinned Paper 26.3 at startup and fail if that contract changes.

RWF exports `BattleSounds`, `VisualOcclusion`, `TacticalReports` and
`TacticalCasting` app ports to its bot adapter. Audible movement, landing,
splashing and combat enter a sequenced three-second bounded sound history.
Each consumer keeps its own cursor, so a slower bot or listening post does
not drain another reader's events. Listening posts publish approximate enemy
sound cells without identity. Smoke uses the same segment/sphere visibility
test for human entity tracking and bot perception; sound and projectiles still
pass. The core `PlayerVisibilityControl` service composes typed staff-vanish,
combat and spectator reasons before changing Paper's per-plugin visibility.
Combat composes smoke and stealth within its reason. Releasing one reason
restores tracking only when every reason for that viewer/target has cleared;
other plugins retain their own hides. Quit, module stop and plugin disable
release the relevant ownership. Fields, devices and cast state expire or clear
when their owner leaves or the match resets.

Ordinary matches use `match.automaticSizing: true`: automatic sizing chooses
the large preset for each map. `/snd size` shows small, medium and large totals,
players per team, and the bot deficit after current humans. Medium targets are
16 combatants for horizontal footprints up to 128×128 blocks, 32 up to
200×200, and 48 above that. Small halves the target and medium keeps it, both
rounded down to equal teams and capped at the smallest team's saved spawn
capacity and `maxCombatants`. Large adds half to medium within those spawns,
then grows by half again (`LobbySizing.LARGE_GROWTH`) up to `maxCombatants`,
sharing spawns: each player starts at the team spawn furthest from everyone
already placed. For example, the training yard defaults to 24 total, Red Sand
Seas to 36, and Apex Expanse to 108. These footprint-based suggestions are
initial tuning values, rather than measured match-quality ratings.

Administrators can use `/snd admin size auto|small|medium|large` or
`/snd admin size team <players>` (humans and bots combined per team). This is
one shared lobby: overrides affect everyone, last until module restart, and
apply when a countdown next drafts bots. An ongoing draft keeps its original
target. A team override follows the map's team count on rotation, bounded by
the server cap; it may reuse spawn positions. Bots fill the deficit up to the
target; missing bots, governor reductions, or additional human joins can
change the actual roster. With `automaticSizing: false`, ordinary matches use
`targetCombatants`, preserving explicit duel and training profiles.
The E2E/full/load gameplay fixtures select Training Yard explicitly because
their geometry assertions use that map. A native preview with `--rwf-map`
selects its requested map; neither selection changes the production catalog.

`snd.yml` also requires an `experience` section: difficulty (`easy`, `normal`,
`hard`), style (`varied`, `push`, `cautious`, `teamplay`), variety (`low`,
`medium`, `high`), and map/kit ID restrictions. Empty restrictions admit every
otherwise available choice. The shipped experience is hard, varied and high
variety, with the existing automatic large lobby sizing. Its explicit pools
admit only the 31 playable imported maps and 24 ported kits; the authored maps
and designed kits remain shipped for development and testing. `/snd settings`
shows the current frozen experience and the next draft's preferences.

Administrators can use `/snd admin settings preset relaxed|balanced|challenging`
or set `difficulty`, `style`, `variety`, `maps` or `kits` individually. With
host settings and bot cheats on, `/snd admin settings cheats <cheat> on|off`
(`superhuman_reflexes`, `wallhacks`, `stat_buffs`, `no_human_helpers`) sets a
lobby's bot cheats as the host's menu does, without hosting; like the host's
choice it applies at the next vote close and resets when the lobby empties. Map and
kit pools accept IDs separated by spaces or commas, or `all`. A restricted kit
pool must contain a universally available starter kit and still respects each
human's unlocks. Overrides stay in memory until restart and apply to the next
map draft. The draft freezes settings and its recorded seed together; late
arrivals retain that experience. The recording's `E/settings` event contains
the effective canonical settings and SHA-256 fingerprint. Presets do not raise
the match cap or enable an unaccepted learned model.

Watchers (`/snd spectate`) are snapshotted through the same keeper under the
`rwf_watch` scope, then put in spectator mode at the map's spectator point
with the match scoreboard; `/snd spectate next` follows the next living
fighter. They are never match members: the read model, the humans rule
(`minHumans`, `noHumansAbort`), team balance and payouts never see them. They
stay through every phase and move to each new map's spectator point, and
`/snd leave`, quitting, the module stopping or (after a crash) the next login
restores them. A member cannot watch; a watcher who joins the lobby keeps the
snapshot taken when they started watching, so no second snapshot overwrites
it.

Leaving a live match (`/snd leave` or a disconnect) forfeits it and restores
the player. Until the match ends, `/snd join` from that player, watching or
not, puts them back on the team they left as a dead spectator
(`MatchEvent.Rejoin`): the forfeit and the leaving time stand, so the payout
and the match record are what they were, and they count as a human again,
which clears the `noHumansAbort` clock. Once the match has ended or is
resetting, `/snd join` watches and joins the next match as before.

`/snd admin showcase [count]` (default `targetCombatants`) starts a bots-only
match from a lobby with no humans in it. It needs the `rwfbots` roster and
refuses while humans are in the match. Acceptance reserves the lobby, settles
its ballot with the domain's seeded tie-break, and waits for terrain and map
resources (including confirmed bot navigation) before the first bot draft.
Candidate visits and showcases use the same activation path and map limits.
Pending starts block human admission and duplicate starts; stopping or
superseding the request prevents a late completion from drafting. The showcase
is adapter state, not a domain mode: the countdown fills to `count`, the humans rule is off, and
humans may watch but not join. It plays, records and stores like any match
(bots are never paid, so it pays nobody) and the lobby after it is normal.
Operator integrations that must inspect pristine terrain first use
`ShowcaseControl.prepare(lobbyId)`: it settles only that exact empty lobby's
ballot and activates the chosen map without drafting or reseeding. Wait for
the ready chosen map in `Lobby`, inspect it, then call `startSeeded` separately.

Matches are recorded under pseudonyms (positions, actions, results) to
`plugins/TheStorm/rwf-recordings/yyyy/MM/dd/<matchId>.rwfrec.gz` for review and
bot training; every joining human is told so on entry. Pseudonyms are
HMAC-SHA256 over the salt in `RWF_RECORDING_SALT`, which must be set when
`recording.enabled` is true. A recording is written as
`<matchId>.rwfrec.gz.part` and renamed to `<matchId>.rwfrec.gz` only once its
end row is written, so a `.rwfrec.gz` file is always finished. At enable,
recordings are pruned by age and size, but only archived ones: a recording is
archived when a sibling `<file>.archived` marker (`rwf-archive-v1`, object key,
confirmed SHA-256, size, tab-separated) matches its size. The archiver writes
the marker only after the object store has confirmed the upload: the
`the-storm-rwf-recording-archive` Temporal schedule (`packages/temporal`,
with its independent gate documented in the feature flags reference above)
reads finished recordings through
`kubectl exec`, stores them in the SeaweedFS bucket `the-storm-rwf-recordings`
(protected, backed up daily) under `the-storm/rwf-recordings/<path>`, reads each back and hashes it, then writes
the marker. `server/owned/plugins/TheStorm/rwf-archive.json` is the contract
both sides check (`ArchiveContractTest` on the plugin side). A recording
without one is never deleted, however old or however far over `maxBytes`; the
module warns how far unarchived recordings hold the folder over the cap.
`.part` files from a crash are never touched.

A recording is gzipped UTF-8 text, one tab-separated row per line, written by
`RecordCodec` (format version 4; `RecordCodecTest` also preserves the version 2 golden copy and `MatchReplayTest` round-trips every version 4 row). Tabs,
newlines and backslashes inside a field are escaped with a backslash. Ticks
count from the moment the match went live, at 50 ms each.

| Tag | Row                                                                                                                                                                                                                                                                                            | When                                                                |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `H` | version, match id, map id, map block SHA-256, seed, rules version                                                                                                                                                                                                                              | once, first                                                         |
| `R` | pseudonym, team, kit, bot (`true`/`false`)                                                                                                                                                                                                                                                     | once per combatant, after `H`                                       |
| `E` | tick, kind, subject, detail                                                                                                                                                                                                                                                                    | each match event                                                    |
| `F` | tick, pseudonym, x, y, z (1/32 block), yaw (0-255), pitch (-64..64), health (1/4 point), held slot, flags (sneak 1, sprint 2, fire 4, block 8)                                                                                                                                                 | everyone every tick (20 Hz); bots every other tick before version 4 |
| `N` | tick, pseudonym, keys (forward 1, back 2, left 4, right 8, jump 16, sneak 32, sprint 64), yaw (0-35999), pitch (-9000..9000), attack, use, hotbar slot (0-8), client sequence, acknowledged observation tick or -1, source (`HUMAN`, `AUTOMATED`, `MISSING`); angles in hundredths of a degree | humans only, every tick                                             |
| `O` | tick, pseudonym, observation contract id, normalized float values in contract order                                                                                                                                                                                                            | humans every tick when rwfbots provides its observation port        |
| `I` | tick, pseudonym, kind, target                                                                                                                                                                                                                                                                  | each bot intent                                                     |
| `V` | tick, chosen map, then each candidate map and its votes, in ballot order                                                                                                                                                                                                                       | once, at tick 0 (version 4)                                         |
| `D` | tick, victim, killer or `-`, cause (attack type name), weapon or `-`, distance in blocks or `-`, then `pseudonym=share` per assist (share of the damage, 0 to 1]                                                                                                                               | each death (version 4)                                              |
| `C` | tick, speaker, channel (`global`, `team`, `dead`), length; then the text for a rostered bot only, empty for a human                                                                                                                                                                            | each chat line (version 4)                                          |
| `B` | tick, x, y, z, block state, reason (`CRATER`, `REVERT`, `BARRICADE`, `BANNER`)                                                                                                                                                                                                                 | each block the match changes (version 4)                            |
| `J` | tick, shooter, kind, x, y, z, velocity x, y, z (blocks per tick)                                                                                                                                                                                                                               | each projectile launched (version 4)                                |
| `A` | tick, user, ability id, target or empty                                                                                                                                                                                                                                                        | each ability use (version 4)                                        |
| `U` | tick, subject, effect id, amplifier, duration ticks                                                                                                                                                                                                                                            | each effect applied (version 4)                                     |
| `K` | tick, earner, streak id, kill count                                                                                                                                                                                                                                                            | each killstreak reward (version 4)                                  |
| `S` | tick, poison stage, `TEAM=alive` list, `bomb=STATE` list (`IDLE`, `ARMING`, `ARMED`, `DEFUSING`, `DESTROYED`)                                                                                                                                                                                  | every 100 ticks (5 s) while live (version 4)                        |
| `X` | tick, winner or `-`, reason                                                                                                                                                                                                                                                                    | once, at the end                                                    |
| `P` | pseudonym, credits                                                                                                                                                                                                                                                                             | once per paid human, after `X`                                      |

Every hit that lands between members with a known attacker is an `E` row of
kind `hit`: the attacker as subject, and detail `victim;class;cause;damage`,
class being `projectile` (arrows, crossbow bolts, tridents), `melee` or
`other` by the attack type's flags. `J` rows come from bow and crossbow shots
only, so a thrown trident's hits are recorded but not its throws. A recording
that writes `hit` rows opens with `E 0 capabilities match hits` (a
comma-separated list); readers treat hits as unknown in a recording without it,
since an older recording with no `hit` row may still have seen hits.

The dedicated Fabric preview client sends complete `N` controls at 20 Hz through
`thestorm:rwf_input`. `/snd recording` reports whether the Storm client is
sending manual controls and acknowledging combat observations. Chat and menus
pause controls; the status read does not consume them. Vanilla sessions remain
diagnostic, and whole-match eligibility is decided by the dataset exporter.
The client's sequence and acknowledgement of
`thestorm:rwf_observation` connect each action to the server observation the
client received. Tick offsets use Paper's tick counter. Ordinary clients, missing
packets and already-consumed packets produce `MISSING` diagnostic rows using
Paper's movement input and server rotation; missing attack/use labels are never
treated as human demonstrations. Preview automation marks controls `AUTOMATED`.
Recording leaves manual keyboard and mouse input under the player's control.
Attack and use callbacks retain clicks released before the end-of-tick sample.

Every living human combatant also contributes server-observed action events,
regardless of client. Recordings that advertise `player-actions` in the
capabilities row include `E` events with the combatant pseudonym and tick.
`player-swing` stores the observed hand. `player-interact` stores
`RIGHT_CLICK_AIR`, `RIGHT_CLICK_BLOCK` or `ENTITY`, followed by a semicolon
and the hand. These events describe what Paper received, including attempts
the game refused. A swing does not establish a physical attack-button press
and absence of an event does not establish a negative input label. Keep these
observations separate from the Fabric client's acknowledged controls when
building a dataset.

The `server-input-v1` capability adds a `server-input` event when Paper first
reports movement controls for a combatant and when that evidence goes away.
An observed neutral state is valid. A client that never reported movement
does not supply a movement label merely by being on the roster.

To export movement labels from ordinary clients, review the original match
recordings and provide a JSON object mapping match IDs to the SHA-256 hashes
of recordings verified as genuine play. Keep this file and the recordings
in private storage. The exporter audits older, unverified, scripted, and
incomplete recordings separately. It pairs each eligible input with the
preceding tick's fair observation, splits at gaps, and keeps whole matches
together across train, validation, and test.

```bash
bun run bots:dataset inspect <recordings> --source server-movement --verified-manifest <reviewed.json>
bun run bots:dataset export <recordings> --source server-movement --verified-manifest <reviewed.json> --output <movement-dataset>
bun run bots:movement-baseline <movement-dataset>
```

The baseline reports held-out movement accuracy and compares it with the
most frequent label in training for each action. Its dataset has no attack
or use targets and is separate from the exact-control Trooper dataset.

`O` uses `plugin/modules/sndbots/src/main/resources/snd-combat-v1.tsv` as the
language-neutral order and normalization contract. It contains own state,
visible targets, decaying last-seen sightings and local terrain rays. Current
hidden enemy positions and enemy health are absent. Roster and outcome rows
remain evaluation metadata, separate from actor observations.

`F`, `N` and `O` rows are per-tick samples. A writer that falls behind drops
nothing: samples wait in memory and the log warns once the backlog passes
20,000. Only past 2,000,000 waiting samples, which only a stalled disk
reaches, are new ones dropped; every drop is logged as an error, the count is
stored in `snd_match.dropped_frames`, and a finished recording with drops logs
`rwf_recording_dropped_frames=<n>` at error level. Every other row is always
written. A reader reads versions 2, 3 and 4 explicitly (`RecordCodec.read`
streams a file row by row for replay); version 2 lacks complete controls and
is excluded from training, and version 3 has no occurrence rows. Unknown
versions and corrupt contracts fail validation.

For local human demonstrations, run `bun run client preview --rwf-duel` from
this package. It starts a disposable Paper server with one Trooper bot and a
six-second countdown. Join with `/snd join`, select `/snd kit trooper` before
the start, and play using the real keyboard and mouse. The regular preview
command keeps the full team setup for other-kit or team recordings. In the
one-human duel preview, the first match is still started manually; after a
completed match resets, the preview rejoins the human and selects Trooper for
the next game. It automates lobby commands only, never gameplay controls. The
server's owned configuration stays unchanged. Add `--rwf-map <id>` to select a map
installed in owned content. Its `scenario.json` must match the neutral
`rwf-map-scenarios.json` registry and bind the schematic hash, full region and
source-team mapping and starts. A disposable duel gives Red/Blue exactly the
two declared scenario positions and facings, including authored starts, and
rebakes their bomb goal fields while retaining the full terrain;
ordinary preview retains the map's original team count. Stop with the printed session path:

```bash
bun run client stop --session .cache/client/<session>/session.json
bun run bots:dataset inspect .cache/client/<session>/recordings
bun run bots:dataset export .cache/client/<session>/recordings --output .cache/rwf-dataset
bun run test:learning
```

The launcher gracefully stops Paper and exports recordings into the session's
artifact directory before removing its container. The dataset exporter accepts
only naturally completed duels (`LAST_TEAM_STANDING` or `DRAW`), with a valid
rostered winner or a winnerless draw. Stopped matches remain diagnostic and
cannot supply demonstrations. Samples cannot extend past the end tick; only
validated human payout rows may follow the end row. Export accepts
human Trooper combat in two-combatant matches, sword selected, without an
authored item action, and with an acknowledged observation no older than two
ticks. Gaps and automated input break recurrent sequences; they are never
interpolated. Movement labels use the acknowledged observation's facing basis.
Pass multiple recording directories to combine sessions. At least ten usable
matches are required for a seeded 80/10/10 split, keeping all actors and segments
of each match together. Inspection reports action histograms; export rejects
captures without attacks or movement. The manifest pins the observation contract and recording
hashes. `--combatants 8` can inspect team captures; the default Trooper pilot
export remains restricted to duels. These commands prepare data; they do not
train or enable a learned controller.

The Trooper behavior-cloning tools live in `tools/learning`, with dependencies
pinned by `uv.lock`. Run these commands from this package:

Package Python commands, Gradle's archive/restore tests, map import and recording
validation all use this locked environment explicitly. They require `uv` and do
not depend on the host's `python3` selection. Server runtime scripts use the
Python supplied by the server image.

```bash
uv sync --project tools/learning --locked
uv run --project tools/learning --locked python tools/learning/train.py .cache/rwf-dataset --output .cache/rwf-models/seed-17 --device mps --seed 17 --max-seconds 3600
uv run --project tools/learning --locked python tools/learning/export.py .cache/rwf-models/seed-17 --output .cache/rwf-models/seed-17-onnx
bun run test:learning
bun run lint:learning
bun run typecheck:learning
```

The trainer requires dataset export schema 3, which pins the three split files
by SHA-256 and binds every match and sequence to its map ID and terrain hash.
Re-export older datasets from their original human recordings.
It checks whole-match isolation, fresh observation acknowledgements and
continuous control sequences before training. Evaluation splits contain new
matches on known maps; training across every validated map does not measure
generalization to unseen maps. The actor receives only the 34
fair observation values, uses a 128-unit LSTM, and produces five categorical
heads for movement, jump, sneak, sprint and attack. Memory resets at segment
boundaries and carries across truncated training windows; padding contributes
no loss. Validation selects the best checkpoint; test matches stay out of
optimization and checkpoint selection.

Choose `--device cpu` or `--device mps` explicitly. An unavailable MPS device
fails. Each BC invocation has a cooperative wall-clock limit (at most eight
hours), checked between training and validation windows. Reserve this time
within the pilot's per-seed budget. The Paper PPO runner described below includes
BC initialization in its cooperative invocation budget; the three-seed pilot's
durable total budget requires separate orchestration. Checkpoint and export directories must be new.
Their manifests pin weights, feature order and the observation contract and
remain `unaccepted`. ONNX export checks CPU parity for 16 recurrent steps at
batch sizes 1, 3, 20 and 100; Java inference and combat acceptance require
separate verification.

For an accelerator and export check without human recordings:

```bash
uv run --project tools/learning --locked python tools/learning/verify.py --device mps --output .cache/rwf-training/mps-check
```

This command uses synthetic data and writes an explicitly unaccepted diagnostic
checkpoint, ONNX actor and `verification.json`. It verifies training mechanics
and numerical agreement, without measuring combat strength or human likeness.

The disposable fixture plugin also exposes `rwflearn` through authenticated
console/RCON. It runs two skill-1 Troopers on Paper with equal kit statistics;
the candidate keeps authored aim and healing, and the basic opponent sprints,
strafes and clicks its sword. The fixture command is absent from `TheStorm.jar`.
Build the jars and run the benchmark from this package:

```bash
mise exec -- gradle -p plugin :dist:assemble
bun run bots:benchmark --matches 4 --probe
bun run bots:benchmark --matches 100
```

Each run owns and removes its disposable server, exports the recordings, and
writes a manifest, per-match results and a report under `.cache/rwf-benchmark`.
The manifest freezes plugin, fixture, kit, map and observation-contract hashes
and records the pinned Paper build, server image and third-party plugins before
trials begin. Trials pair each controller seed across red and blue;
Paper scheduling and physical knockback still introduce runtime variation.
Only a completed 100-trial run with at least 80 wins passes the strength gate.
Draws, stops and 60-second timeouts count as non-wins. A failed 100-trial gate
exits with status 1 after exporting evidence and removing the server. Short
runs are diagnostics.

`rwflearn begin <seed> <red|blue> <authored|external> [opponent]`
requires an empty lobby on the fixture's admitted map. The optional opponent defaults to the
frozen basic controller. Stationary does not move or attack; chase closes and
attacks without strafing; authored uses its normal combat and healing.
`authored-pressure` closes to 2.5 blocks and `authored-patient` prefers a
2.7–3.0-block spacing band; both keep authored aim, click timing and healing.
These movement variants are confined to the disposable fixture. The `historical`
opponent requires external mode and controls the second body with a frozen actor.
`rwflearn state` returns a version-3 JSON envelope, defined with its action
layout in `plugin/modules/sndbots/src/main/resources/rwf-duel.json`. Actor
input is exclusively its 34-value `observation` vector, ordered by the same TSV
as human recordings; damage totals and outcomes are separate evaluation data.
The context fields `tick`, `elapsed` and `hp` describe the last captured frame
before commands were applied; terminal `hp` is not the final health after a hit.
`rwflearn act <match> <body> <life> <tick> <move> <jump> <sneak> <sprint> <attack>`
uses the dataset's nine movement labels and 0/1 button values. The server checks
match, body, life, monotonically acknowledged ticks and a maximum age of two
ticks, and retains the acknowledged facing for movement. Item use, aim and
noncombat actions stay authored. Missing or expired actions restore authored
control. `rwflearn cancel` stops only the exact bots-only experiment; experiments
do not update personality ratings and cannot control the successor match.
`tools/learning/duels.ts` provides the validated asynchronous RCON client.
Historical duels additionally expose `opponentFrame` with that body's own fair
observation, body/life/tick and applied-control acknowledgements. `rwflearn acts`
accepts two consecutive nine-field action contexts, with distinct bodies and the
same tick. It validates both before accepting either. Each body has independent
action clocks, facing contexts and fallback accounting.

The PPO runner owns a disposable Paper server and a Python worker. RCON
credentials stay in the server owner; the worker receives only validated
observations and sends control requests over its private process pipes. From
this package, after building the fixture and plugin jars:

```bash
bun run bots:ppo --dataset .cache/rwf-dataset --checkpoint .cache/rwf-models/seed-17 --device mps --seed 17 --seconds 3600 --opponent basic --output .cache/rwf-ppo/seed-17
uv run --project tools/learning --locked python tools/learning/export.py .cache/rwf-ppo/seed-17/learning/final --output .cache/rwf-ppo/seed-17/onnx
bun run bots:ppo --diagnostic --updates 1 --episodes 2 --seconds 240 --device mps --output .cache/rwf-ppo/diagnostic
```

Outside diagnostic mode, a genuine human dataset is required. An optional BC
checkpoint must pin that dataset; otherwise BC initializes the actor within
the same invocation. PPO uses four epochs, 64-tick recurrent windows, clipped
policy and value objectives, and imitation from the human training split.
It recomputes recurrent prefixes with the current weights for every window.
Validation and test matches do not enter PPO optimization or checkpoint selection.

PPO freezes every installed map's training scenario, terrain hash and scenario
hash in `training-maps.json`. Installed folders must match the neutral scenario
registry exactly; the separately versioned training-only scenario catalog can
replace starts in disposable servers without changing that registry. Collection
pairs red and blue on each map before advancing
through the sorted catalog, then repeats the catalog. Each successful rollout
records these identities, and the owner checks them against the fixture's
original native setup. Map changes require an empty lobby; the old sandbox is
stopped before a new one opens. All map staging, boot and transitions consume
the same original seed deadline. A pilot cannot freeze until confirmed actor
controls from both sides of every admitted map have contributed to completed
optimizer steps. Diagnostics select Training Yard only.

Strength evaluation freezes the same catalog as the pilot and distributes the
fixed 200 games per opponent across every admitted map. Each environment seed
is paired across red and blue against both opponents. Maps receive either the
same number of pairs or one additional pair; the catalog must fit within the
100 available pairs. All trials on one map run together before the sandbox
changes. Version-2 reports bind every game to its terrain and scenario hashes;
the owner saves and verifies the original Paper setup for every evaluation
duel. An omitted map, changed hash, reordered game or repeated match invalidates
the run. This evaluates admitted training maps with fresh environment seeds;
it does not measure performance on unseen maps. The existing win thresholds,
one-shot evaluation claim, deadlines and no-retry rule apply across the catalog.

Damage rewards use cumulative Paper damage sampled before any body acts, with
`(damage dealt - damage received) / 20`, a `0.001` decision cost, and a `+1/-1`
terminal win/loss bonus. Aim, item use, healing and navigation remain authored.
Paper confirms which submitted decisions actually controlled a body; only
those receive actor loss. Unapplied decisions still train the value function.
Skipped 20 Hz observations or expired contexts discard the whole episode;
an action that races with the duel ending does the same, using the fixture's
explicit `duel no longer live` response. Malformed requests still fail loudly;
three consecutive discarded episodes stop collection for repair. Budget
expiry during an optimizer update restores its starting weights.

Each run freezes the runtime inputs and writes automated rollouts, reports and
an `unaccepted` actor checkpoint. Diagnostic initialization is synthetic and
cannot pass a pilot quality gate. The owner starts its deadline before launching
uv/Python, charges imports, BC, device warmup and Paper boot to the same window,
and kills the worker's private process group at that deadline, including Python
children of uv. The running watchdog uses a monotonic timer; SIGINT/SIGTERM
also cancel that owned group. The worker reserves 15 seconds within
the window to serialize its final actor; server cleanup may finish afterward.
Every owned Paper session retains `server.log` in its map output before removing
the container, including headless diagnostic failures. A failed command stops
the worker; retained logs are for investigation and do not authorize a retry.

The three-seed pilot initializes BC independently from the same human dataset
and runs each seed for at most eight hours, sequentially. It freezes the trainer
sources, uv lock, curriculum, runtime and all dataset split hashes. Run from this
package with freshly built plugin and fixture jars:

```bash
bun run bots:pilot --dataset .cache/rwf-dataset --device mps --seeds 17,18,19 --output .cache/rwf-pilot/trooper
bun run bots:pilot --resume --output .cache/rwf-pilot/trooper
bun run bots:pilot --diagnostic --device cpu --seeds 17000,17001,17002 --output .cache/rwf-pilot/diagnostic
```

The curriculum in `tools/learning/curriculum.json` allocates the remaining PPO
window to stationary targets (10%), chase/strafe (15%), authored styles (35%),
then historical opponents (40%). Each phase must complete its minimum updates
before advancing, so slow boot or training cannot skip a phase. A snapshot is
frozen at BC initialization, each phase transition and every 25 updates.
Historical matches sample the BC anchor plus the latest fifteen snapshots,
using the same frozen opponent for each red/blue pair. Its weights are loaded
with strict hash checks and disabled gradients; its memory resets each duel.
Both policies receive only their own 34 fair features. Skipped observations
continue to censor the entire duel.

Immutable, fsynced seed claims and results record the original deadline and
final actor hashes. Concurrent owners cannot claim the same seed. `--resume`
continues only pending seeds after orderly frozen results, using the exact
recorded inputs; it verifies previously frozen artifacts and never renews a
claimed seed's window. A running, interrupted or failed seed stops the pilot
for repair. Failure does not automatically retry training or start more seeds.
The diagnostic preset instead allows three 300-second windows and seven updates
per seed, exercising every opponent and phase with synthetic initialization.

Finishing training only freezes candidates. The runner reports `unaccepted`
and `pilotAcceptanceChecked: false`; frozen combat gates and blind human
comparisons are separate acceptance work. It does not enable learned control
in ordinary matches.

Frozen strength evaluation runs every sealed pilot actor against the same
native runtime and frozen authored/basic opponents:

```bash
bun run bots:evaluate --pilot .cache/rwf-pilot/trooper --device cpu --output .cache/rwf-evaluation/trooper
bun run bots:evaluate --diagnostic --checkpoint .cache/rwf-ppo/diagnostic/learning/final --device cpu --output .cache/rwf-evaluation/diagnostic
```

`tools/learning/evaluation.json` fixes 200 games per opponent for each of the
three seeds, paired red/blue at 100 fresh environment seeds. Each actor needs
120 wins against authored and 160 against basic; draws and 60-second timeouts
count as non-wins. Checkpoint hashes, original dataset hashes and native runtime
must match the sealed pilot. Evaluation freezes its own tooling and verifies
those inputs before and after each actor. Evaluation seeds cannot overlap that
actor's training games. There are no optimizer steps or outcome-dependent
retries. A fsynced claim prevents automatic repetition of an interrupted or
failed pilot evaluation. Investigate such a run before any recovery.

Unlike PPO collection, the evaluator keeps a duel's result when ticks are
missed. It resets memory at observation gaps, records rejected actions and
authored fallback counts, and fails the run on an interrupted duel instead of
selecting a replacement. `games.jsonl` is flushed and fsynced after each result;
native recordings are exported beside each seed's report. Each evaluation
worker has an eight-hour hard window including startup; diagnostics have five
minutes and only two games per opponent (`--matches 4` allows four). Diagnostic
results cannot pass the gates. A completed failed real strength gate exits 1
after cleanup and report export. Passing strength leaves the model unaccepted:
blind preference, Java inference parity and production-shape load verification
are separate requirements. No evaluation command enables ordinary learned play.
Console-transport results include authored fallbacks, so inspect their counts
when assessing the controller; they do not establish sustained Java inference
or its two-tick delivery gate.

Blind preference reviews use a separate fixed capture schedule and a sealed
ballot. They compare the first sealed pilot seed against authored combat;
all three pilot seeds must first pass both strength gates. No seed is selected
by evaluation score. Genuine dataset files, checkpoint hashes, the original
claimed strength run and native runtime inputs are verified before preparation.

```bash
bun run bots:preference schedule --pilot .cache/rwf-pilot/trooper --evaluation .cache/rwf-evaluation/trooper --model .cache/rwf-pilot/trooper/seed-0/onnx
bun run bots:collect-preference --pilot .cache/rwf-pilot/trooper --evaluation .cache/rwf-evaluation/trooper --model .cache/rwf-pilot/trooper/seed-0/onnx --output .cache/rwf-preference/capture
bun run bots:preference prepare --pilot .cache/rwf-pilot/trooper --evaluation .cache/rwf-evaluation/trooper --model .cache/rwf-pilot/trooper/seed-0/onnx --clips .cache/rwf-preference/capture/captures.json --output .cache/rwf-preference/review
bun run bots:preference score --pilot .cache/rwf-pilot/trooper --output .cache/rwf-preference/review --answers .cache/rwf-preference/review/public/answers.json
bun run bots:preference verify --pilot .cache/rwf-pilot/trooper --output .cache/rwf-preference/review
bun run test:preference-media
```

`schedule` prints the exact twenty paired red/blue matchups at fresh environment
seeds and the candidate/runtime fingerprints. `collect-preference` verifies genuine
pilot eligibility, builds and fingerprints the native inputs, and seals one
exclusive capture claim in the pilot before allocating a disposable server.
Diagnostic pilots are refused. An interrupted or failed collection keeps its
claim and original evidence; the command has no resume or reroll option.

The collector stages and warms the exact actor through `rwfinfer load`, attaches
one native spectator, and records each scheduled learned/authored matchup once
against the authored opponent. All forty matches use the same camera, FOV and
resolution, with HUD and nameplates hidden. Each 1280x720, 30-fps clip covers the
first 600 live ticks, holding the original terminal render if combat ends early.
Losses and early endings remain. The recorder waits for the lobby between matches
and retains the full terminal outcome even when it occurs after the clip.

Before either fighter acts, the fixture samples an original setup receipt from
Paper: roster join order, personalities, fresh body identities, team, kit, spawn,
facing, velocity, health, held slot and world lighting. The neutral
`rwf-duel-setup.json` contract fixes the spawn and equipment requirements; paired
receipts must agree except for fresh identities and absolute world ticks. Each
completed match envelope is sealed before the next match starts. After shutdown,
the collector validates every exported schema-3 recording's actual domain seed
against its scheduled controller seed, checks that model/runtime/renderer inputs
stayed unchanged, and seals `captures.json` and `verification.json`.

Preparation requires this claimed collection and rechecks the setup receipts,
separate full-match clocks, every original PNG, encoded streams, recordings,
delivery accounting and frozen inputs before creating the blind pack. Hand-written
capture declarations or diagnostic pair outputs cannot substitute for it.

The Java-model sandbox can own a native spectator and record a diagnostic pair:

```bash
bun run bots:java-video --model .cache/rwf-pilot/trooper/seed-0/onnx --output .cache/rwf-java-video/trooper
bun run bots:java-video --model .cache/rwf-pilot/trooper/seed-0/onnx --opponent authored --output .cache/rwf-java-video/trooper-authored
```

This command stages and warms that exact unaccepted export, attaches one native
client to the same disposable Paper instance, and runs a separate warm-up duel
before recording one Java-controlled and one authored match against the basic
opponent (or `--opponent authored`) at a common controller and domain seed. It
uses the same pair recorder and setup checks as the twenty-pair collector.
The guarded seeded showcase port
requires the exact empty lobby, preserves its identity and map, and settles the
seeded world time before countdown. This also fixes team tie-breaks for the stable
bot join order. Wall-clock timing and asynchronous inference can still change the
combat trajectory. Every match runs once. Losses and early terminal
frames remain in the evidence. `inputs.json` hashes the actor, model manifest,
native environment, renderer sources, compiled client classes, resources and
client artifact before capture; the command checks those inputs again afterward.
Each schema-3 native frame uses the latest received Paper marker for its world
tick and retains the sampled client game clock separately as `clientWorldTick`.
Client clock corrections therefore remain visible without being mistaken for
a reversed authoritative duel clock. Frame clocks must exactly equal their
received markers; native monotonicity, missing-tick, pixel and camera gates remain.
Older schema-2 native receipts are rejected by the current encoder.
Each clip retains its frame receipt, separate full-match clock, original terminal
state and Java delivery metrics. After graceful shutdown, it validates and hashes
the original complete schema-3 bot-only Trooper recordings, including checking
that each header's domain seed equals its requested controller seed. The native
fingerprint includes the shipped personality YAML as well as map and kit inputs.
Observer cleanup runs
before Paper stops and exports recordings, including when capture fails.

`verification.json` is model-specific diagnostic evidence. It does not establish
genuine pilot eligibility or collect the twenty authored-opponent review pairs,
score a human ballot, accept the model or enable ordinary learned play. The same
owned observer and recorder are available to the fixed-schedule collector.

The native timing bridge is exercised independently of training or voting:

```bash
bun run client preview --rwf-duel --verify-duel-clock
```

To verify a full window that remains live through tick 599:

```bash
bun run bots:verify-live-window --output .cache/rwf-native-window/full-live
```

This diagnostic exports a fixed, unaccepted jump-in-place actor with attack
disabled, verifies recurrent CPU ONNX parity, and stages it in Java against the
fixture's stationary opponent. No training or demonstration data is used. After
a separate warm-up match, the command records 900 native live frames with zero
held frames, waits for the ordinary 1200-tick fixture timeout, and checks that
the separate full clock extends the recorded prefix. It requires sustained Java
action application, zero damage and changing original pixels. Setup, model,
runtime and renderer digests, frame/full-clock receipts, delivery metrics, the
encoded stream and complete original recording remain in the exclusive output.
`verification.json` records the measured live/terminal bounds. Failures preserve
the output and a failure receipt; no automatic retry occurs. This verifies the
timing and recording component, with a diagnostic actor that cannot establish
pilot strength, human preference or model acceptance.

The disposable fixture's console-only `rwfcapture observe <uuid>` admits a
connected native spectator outside the duel roster. `rwflearn` sends a begin
marker, one marker before bot actions each live tick, and a terminal marker
even when combat ends midway through a tick. The shared pure Java codec lives
in the client's `wire` package and is compiled into the fixture jar; it is
absent from `TheStorm.jar`. `storm-duel-clock.json` fixes its byte layout,
enums, bounds, receipt fields and golden packet.

The session actions `duel-arm`, `duel-status`, `duel-seal` and `duel-cancel`
retain a bounded clock journal. Arm with `name`, `seed`, `side`, `mode` and
`opponent` before starting the duel. Sealing writes an exclusive JSON receipt
off the client thread. Missing ticks, stale match identities, reversed clocks
or an invalid observer invalidate the journal. A lost observer does not stop
the bots. Verification retains native outcomes, cancellation and invalidation
receipts plus a live screenshot in the session artifact directory. Clock
receipts remain unaccepted evidence. The framebuffer recorder binds pixels to
the clock with `video-duel-arm`. Its arguments are `name`, `fov`, `seed`, `side`,
`mode` and `opponent`; the native window always contains 900 frames. Wait for
`video-ready` before arming, then for `video-status` to report `READY` before
starting the server duel. The first live payload anchors frame zero;
`video-start` is refused for native captures. Readiness includes the client
overlay and render rate, since entering a world can leave an overlay active
after the position and screen status have updated.

```bash
bun run client preview --rwf-duel --verify-duel-video
```

Schema-3 `rwf-rendered-duel-frames` receipts retain the original camera, frame
timestamps, pixel hashes, received native clock and each frame's current
marker and source-image index. Every live slot uses a separate framebuffer
readback. After an early native terminal event, one original terminal render
is copied for subsequent slots, with identical hashes and explicit source
indices. Missing slots, interrupted duels, stale markers, late first frames
and windows that fail to reach native tick 599 fail validation. A full window
may finish before the match; its clock prefix does not prove a terminal
outcome. The separate complete duel journal retains that outcome.

`video-encode` verifies both receipt versions, original PNG hashes and the
encoded 1280x720, 30-fps, silent stream without overwriting evidence. The
recorder uses a private lossless PNG writer with fast Deflate compression;
two encoder workers share an eight-image backlog and seal the manifest in
original frame order. Channel order, alpha and rows are preserved, and the
backlog limit still fails on overload. It does not change Minecraft's global
encoder settings.
The native video check first runs a separate unrecorded warm-up duel to initialize Paper
combat code and client entity rendering, then records one authored/basic duel.
It retains the warm-up identity, the recorded match's separate clock and
an early terminal hold in a 30-second clip. Its output remains diagnostic,
unaccepted footage; it does not establish candidate strength or human
preference, train a policy, or enable learned play.

The strict `CaptureSet` schema in `tools/learning/preference/gate.ts` defines
`captures.json`: candidate/runtime digests, zero retries, the shared camera and
twenty ordered pairs. Each pair's `learned` and `authored` entries have video and
recording paths plus the terminal `rwflearn state` reply. Learned entries also
include the `rwfinfer metrics` reply's `metrics` object; authored entries use
`metrics: null`. Paths resolve relative to `captures.json`. Learned delivery
counts must match the terminal state. Complete schema-3 bot-only Trooper duels,
unique match identities, common terrain and recorded outcomes are checked.
The original recording header's domain seed must equal the controller's fixture
seed; preparation checks both independently.

Preparation claims the pilot once, freezes all source artifacts and review tools,
and seals randomized A/B labels before publishing footage. `ffmpeg` and `ffprobe`
must be installed, including H.264 encoding support. The pack re-encodes videos,
removes audio, tags, chapters and extra streams, and validates frame count and
format. Reused normalized clips fail. Give the reviewer only `public/`, keeping
plans, native evidence and the answer key private. The reviewer watches A and B
for the indicated red or blue fighter and fills every choice with `A`, `B` or
`tie`, with optional reasons, without reading the private key.

Scoring verifies all frozen inputs and public clip hashes, then seals one
completed manual ballot. Fifteen of twenty votes must prefer learned behavior;
ties and authored votes stay in the denominator. Partial, repeated or reordered
ballots fail. An interrupted pack or completed review cannot automatically be
rerolled. `preference-result.json` binds the result to the actor, pack, plan,
answer key and ballot. This measures a preference for humanlike behavior,
not indistinguishability from a human. Passing leaves the actor `unaccepted`
with ordinary learned control disabled; promotion and the other gates remain
separate.

`verify` rereads the original sealed ballot and recomputes every vote. It checks
the frozen source files, pack, answer key, labels, all forty public clips and the
exact stored result, retaining their hashes for promotion. Repeated verification
does not write or consume evidence. A complete failed review still exits with
status 1; missing, interrupted or changed evidence fails explicitly.

Java inference diagnostics load a frozen, unaccepted ONNX export only in the
disposable fixture server:

```bash
uv run --project tools/learning --locked python tools/learning/java_parity.py --checkpoint .cache/rwf-ppo/diagnostic/learning/final --output .cache/rwf-java-parity/diagnostic
mise exec -- gradle -p plugin :sndbots:actorParity -PactorParityDirectory="$PWD/.cache/rwf-java-parity/diagnostic"
bun run bots:verify-java --model .cache/rwf-java-parity/diagnostic/onnx --output .cache/rwf-java-native/diagnostic
```

The parity command independently carries Java hidden and cell state through
16 steps at batch sizes 1, 3, 20 and 100 against Python expectations. For an
existing candidate, verify its exact ONNX bytes without re-exporting:

```bash
uv run --directory tools/learning --locked python -m promotion.parity --checkpoint "$PWD/.cache/rwf-ppo/diagnostic/learning/final" --actor "$PWD/.cache/rwf-java-parity/diagnostic/onnx" --output "$PWD/.cache/rwf-java-parity/exact-candidate"
mise exec -- gradle -p plugin :sndbots:actorParity -PactorParityDirectory="$PWD/.cache/rwf-java-parity/exact-candidate" -PactorParityReceipt="$PWD/.cache/rwf-java-parity/exact-candidate/java-receipt.json"
```

Preparation copies the candidate bytes, checks the full export metadata against
the checkpoint, and compares Python and CPU ONNX Runtime with independent
recurrent state. Java rejects mismatched artifact bindings, missing cases,
unknown fields and inaccurate outputs. The versioned `rwf-actor-parity.json`
contract fixes the replay batches, steps and elementwise tolerances. The
exclusive receipt binds the actor, export manifest, checkpoint, weights,
observation contract and sample file by SHA-256. It leaves the model unaccepted;
strength, blind preference, native load and regression gates are still required.

Accepted Java loading requires an additional `promotion_sha256` field and its
matching `promotion.json`. The versioned `rwf-actor-promotion.json` resource fixes
the gate thresholds and proof field inventory. `source-manifest.json` retains
the original unaccepted export bytes; the accepted manifest may change only its
acceptance label and add the promotion fingerprint. All evidence is portable:
each catalogue entry has the relative name `evidence/<sha256>.blob`. Loading
checks every checksum, requires every referenced artifact, and rejects symlinks,
unknown proof fields and missing evidence before opening a native session.

The runtime checks all three original eight-hour seed budgets, the first sealed
candidate, 200 matches against each opponent, the sealed twenty-pair human
ballot, the exact Java parity receipt, the 20/50/100-body load windows, and the
required regression inventory and advancement floors. It recounts strength
outcomes and blind votes and rebuilds load coverage, timing and delivery from
the original command stream. Evidence remains unaccepted until assembled into
a complete bundle. These checks protect artifact integrity and enforce the
fixed gates; genuine human recordings and votes must come from the recording
and review workflows above.

Java promotion bundles the neutral training-map and strength-evaluation
contracts from `tools/learning`. It requires version-2 strength evidence and
the same sorted map identities, terrain hashes and scenario hashes in the
pilot inputs, every trained checkpoint, the evaluation plan and every duel.
Every admitted map must fit the paired 200-game schedule; omitted maps and
changed, repeated or reordered games fail validation. Report fields are checked
against the neutral inventory before native actor allocation. Java's schedule
is tested against independently generated Python expectations across 32 maps.

`bots:promote` assembles the original passing evidence into a new local bundle:

```bash
bun run bots:promote --pilot .cache/rwf-pilot/trooper --evaluation .cache/rwf-evaluation/trooper --model .cache/rwf-pilot/trooper/seed-0/onnx --review .cache/rwf-preference/review --parity .cache/rwf-java-parity/exact-candidate --receipt .cache/rwf-java-parity/exact-candidate/java-receipt.json --load .cache/rwf-java-load/trooper --regressions .cache/rwf-regressions/trooper/regressions.json --output .cache/rwf-accepted/trooper
```

Collect the required regression inventory into one fresh directory:

```bash
bun run bots:collect-regressions --model .cache/rwf-pilot/trooper/seed-0/onnx --output .cache/rwf-regressions/trooper
```

This runs all seven fixed cases sequentially on the same frozen actor, native,
renderer and Java simulation inputs. Each native case owns a disposable Paper
server and original recording. The collector retains failed attempts and stops
at the first failure; it never retries or borrows a successful case from another
attempt. The output stays unaccepted and leaves learned control disabled.

`--regressions` must name the collector's original `regressions.json` suite.
Promotion replays every original native command, recording and simulation tick,
checks abort settlement against the saved SQLite database, checks healing against
authored personality content, and reapplies the unchanged advancement floors.
It verifies receipt and runtime hashes and archives the original evidence. The
separate `measured-regressions.json` contains independently derived aggregates in
the existing neutral Java promotion format; aggregate-only input cannot pass.
The suite supplies one check per complete case with no failures or skipped cases.
Unit fixtures and diagnostic pilots cannot establish model acceptance.

Disposable regression fixtures can bind a controller with
`CombatHarness.attachAuthored(botSlots, controller)`. This binds the next exact
draft once and leaves ordinary personality selection, kit plans, difficulty,
match-derived randomness, late arrivals, healing habits, governor thinning and
rating settlement in place. Reflex inputs remain authored; the attachment owns
the body-command hook and receives fair observations. Its successor match is
unaffected. Ordinary accepted-model inference does not start while a fixture
owns that hook. Controlled duel and load attachments retain their fixed Trooper
rosters and experiment seeds. An attachment alone supplies no regression proof;
acceptance still requires the complete measured evidence above.

To exercise the authored attachment's native journal with an unaccepted export:

```bash
bun run bots:verify-regression-capture --model .cache/rwf-java-parity/exact-candidate/onnx --output .cache/rwf-regression-capture/diagnostic
```

One disposable Paper server loads and warms that exact Java actor, arms the
`native-team-advancement` case once, and runs a normal sixteen-bot showcase to its
original ending. Only eligible Trooper sword controls use the actor; other kits,
aim and item actions remain authored. The console-only fixture retains every
selected command and action context, native tick/batch, match transition and
actual before/after damage measurement in a bounded journal. Sampling drains
are fsynced to `commands.jsonl` before the next request. The verifier recounts
every row, checks body/life/kit/tick eligibility and two-tick action age, rebuilds
the selected controls with their original authored target identity, and checks
authored fallbacks and original batch totals.

The original console requests are bracketed by journal checkpoints. The complete
recording must match every native body's test pseudonym, team and kit, keep each
living body's two-tick frame cadence, and match the native normal ending. Both
teams must meet the existing spacing, width at eight seconds and contact,
ten-second advancement, and winding floors. The verifier rejects incomplete
trajectories and fails on any missed floor.

The ticker checks the rules' current fighting roster before each body acts. A
body killed by an earlier command in the same tick cannot act from the old world
snapshot, even when the match continues for its teammates.

The exclusive output keeps model/runtime/renderer fingerprints, the complete
schema-3 recording and measured team trajectories. Failure preserves the attempt;
there is no automatic retry. `verification.json` explicitly records diagnostic
scope and supplies no seven-case regression pass or promotion input. Acceptance
requires the full regression inventory, native combat checks and simulation
floors above; this command does not train, accept a model or enable rollout.

The authored simulation advancement regression has its own original-evidence
capture:

```bash
bun run bots:verify-simulation-floors --model .cache/rwf-java-parity/exact-candidate/onnx --output .cache/rwf-regression-capture/simulation-floors
```

The offline Java producer runs the same 16 strategy pairings, fixed seeds and
measurement windows as `AdvanceTest` on the shipped training yard. Its exclusive,
fsynced `simulation.jsonl` retains every tick's body identity, kit, position,
liveness, attack targets and slot, plus the original Java measurements. The
TypeScript verifier replays those ticks independently, requires agreement with
Java, and applies the unchanged simulation width, attacking-team advancement and
winding floors. It preserves anchor exclusions and the existing median convention.
Missing ticks, changed pairings or seeds, incomplete cases and aggregate-only
claims cannot pass. Actor/native inputs, the actual Java classpath and producer
sources are fingerprinted before and after capture; failures retain the attempt
without an automatic retry. These authored simulation records are regression
evidence only. They supply no demonstrations, training data, native combat proof
or model acceptance; training continues to use real Paper interactions.

To verify Java-controlled sword damage against a player entering through
`/snd join`, use a separate fresh diagnostic directory:

```bash
bun run bots:verify-human-combat --model .cache/rwf-java-parity/exact-candidate/onnx --output .cache/rwf-regression-capture/human-combat
```

The automated network player joins normally. The fixture picks Trooper kits
through the lobby API during a five-second countdown and offers the player to a
living enemy at 1.75 blocks. It retains native game mode, immunity, health and
contact probes. A pass requires actual health loss from an applied Java sword
command targeting that exact player in the same native tick. It keeps the player
connected through the original match ending, drains inference and replays the
whole journal. The version-2 journal includes target UUIDs and player probes;
older journals fail its contract check. The original schema-3 recording must
contain one player and incomplete (`MISSING`) control provenance from this
automated client, so it cannot supply human demonstrations. This command covers
the player-damage diagnostic only and produces no accepted model or rollout.

To verify the last joined player disconnecting, use another fresh directory:

```bash
bun run bots:verify-last-human-abort --model .cache/rwf-java-parity/exact-candidate/onnx --output .cache/rwf-regression-capture/last-human-abort
```

The automated player starts the same ordinary eight-Trooper match and disconnects
after Java controls have been applied. Original transitions must show the last
player leaving and a winnerless Stop within 120 native ticks; the original log
must confirm the configured five-second grace period. Native entity queries are bracketed by journal
checkpoints: all eight bodies must exist before disconnect and be absent after
the lobby returns. The output retains the original server log, complete stopped
recording, and a private SQLite snapshot. Requerying that database must show a
STOPPED player with no credits owed or paid. This diagnostic supplies no human
demonstrations, complete regression acceptance or rollout.

To challenge a real spectator client in a normal sixteen-bot showcase:

```bash
bun run bots:verify-spectator-immunity --model .cache/rwf-java-parity/exact-candidate/onnx --output .cache/rwf-regression-capture/spectator-immunity
```

The automated client uses `/snd spectate` and is placed next to a living Trooper.
Three native player-attack damage requests must leave its full health unchanged.
A positive control against an opposing fighter must lose health through the same
native damage path, with the exact original damage event inside the command's
journal checkpoints. Minecraft's damage command can report invulnerability even
when Red Warfare cancels vanilla damage and applies its own damage; the verifier
therefore requires measured health and events. It retains raw console responses,
checks that bots never target the watcher, and verifies native spectator mode
and full health through the original normal match ending. The original recording
must contain only the sixteen bots and no human inputs. This diagnostic neither
supplies demonstrations nor establishes the complete regression acceptance gate.

To verify authored healing and ephemeral bot cleanup in another original showcase:

```bash
bun run bots:verify-healing-lifecycle --model .cache/rwf-java-parity/exact-candidate/onnx --output .cache/rwf-regression-capture/healing-lifecycle
```

The producer selects the first eligible Trooper from the ordinary sixteen-bot
draft and its frozen personality content, respecting `never_eats` and
`gapple_hoarder`. Native damage must reduce its health from twenty to eight;
authored item use must consume one of three apples, restore health and grant
four absorption points. Original controls must preserve the full eating interval
without a learned action replacing item use. After Java controls have applied,
the console-only fixture stops that exact match through the existing match API.
Every original body must disappear after the lobby returns. Forced Citizens saves,
registry queries and the retained empty `saves.yml` prove that ephemeral bots did
not enter the persistent NPC registry. The verifier retains and replays the
original journal and stopped all-bot recording. This diagnostic supplies no human
demonstrations, complete regression acceptance or rollout.

To verify native line-of-sight rejection and knockback:

```bash
bun run bots:verify-native-melee --model .cache/rwf-java-parity/exact-candidate/onnx --output .cache/rwf-regression-capture/native-melee
```

The producer selects two opposing Troopers from an ordinary sixteen-bot draft.
Two console-only trials place those same original bodies in melee reach. A
temporary two-block stone wall must produce `NO_LINE_OF_SIGHT` with unchanged
health and velocity. With that wall removed, the actual melee API must reduce
health and apply the rules' horizontal and upward knockback. Each trial restores
the original air blocks before returning, retains native body snapshots and is
bracketed by the original journal. The replay matches the clear hit's exact
damage event and velocity, then independently requires a landed applied Java
sword command with native knockback outside either direct trial. It preserves the
original normal ending and all-bot recording. The shared melee probe contract has
Java and TypeScript validators and enters the frozen input fingerprint. This is
an automated diagnostic; it produces no human demonstrations, accepted policy or
complete regression acceptance.

The producer verifies the sealed pilot and human ballot, recounts the original
strength outcomes, recomputes the full raw load stream, and replays the original
parity samples against the frozen Python weights and exact CPU ONNX export.
Java then checks the portable bundle and repeats the original JNI receipt before
exclusively writing the accepted `manifest.json` and `promotion-result.json`.
`source-manifest.json` retains the unaccepted export; `collection.json` records
the original paths and hashes. Evidence blobs are streamed and deduplicated by
checksum. Source changes, missing evidence, failed gates and existing output
directories fail explicitly. A failed assembly can leave a draft for inspection;
use a new output directory after correcting the cause.

This command only assembles local artifacts. It keeps learned control disabled
and does not publish, deploy, train, collect new votes or extend a pilot budget.
For a read-only numerical recheck of existing sealed samples, use
`promotion.parity --verify-samples <samples.json>` with the original
`--checkpoint` and `--actor` directories instead of `--output`.

The native
diagnostic runs both sides against authored and basic opponents with no Python
action transport. It freezes artifact and runtime hashes, retains every result,
exports native recordings and checks action accounting. Its counters distinguish
unavailable actions from authored-only behavior such as healing.
Expired results and results for retired match/body contexts have separate
counters. Deadline counters include every observed completion, including retired
contexts, so a lifecycle rejection cannot conceal a missed deadline.

Native inference load diagnostics use every shipped module and verify Docker's
four-CPU cap, 8G heap setting and 10Gi memory limit:

```bash
mise exec -- gradle -p plugin :dist:shadowJar :dist:fixturesJar
bun run bots:verify-java-load --model .cache/rwf-java-parity/diagnostic/onnx --output .cache/rwf-java-load/diagnostic
```

The fixture's versioned wire contract is `rwf-inference-load.json` in the rwfbots
resources. Java validates its record fields and each reply; TypeScript validates
the same field inventory and parses replies strictly. A missing or incompatible
contract stops the diagnostics.

The frozen protocol in `tools/learning/load-gate.ts` measures a 90-second baseline,
then 20, 50 and 100 real Troopers for at least 3,000 live ticks per phase. Each
phase also requires 200 ticks with the entire roster alive and observed. Normal
deaths and match endings remain active; successor matches restore the roster
within a fixed budget, and every measured tick and match is retained. Authored
navigation, aim, healing and abilities continue to run; eligible sword controls
use Java inference. The diagnostic harness drives all bodies at 20 Hz without
governor thinning or habit perturbations, so this is a capacity check for that
controller rather than a normal-match rollout test.

Paper tick-end events supply individual server durations. The overall, live and
full-roster populations must each have p95 below 50 ms. At least 99% of attempted
body inferences must be observed within two ticks; skipped, rejected and final
pending requests count against that fraction. Action age, full-batch size and
native damage are also checked. `samples.jsonl`, `phases.json`, recordings and
`verification.json` retain the evidence and input hashes. These bars supplement
the existing authored load tests and gameplay floors; they do not replace them.

Before writing its final report, the load runner reconstructs baseline and phase
windows from every raw command reply. The declared tick arrays, match schedules
and before/after counters must match that complete stream. Missing or duplicated
ticks, foreign or oversized body populations, counter resets and pending work at
the start of a window fail. Slow ticks, deaths, skipped requests and requests
pending at the final boundary stay in their original denominators. This checks
the load evidence; it does not accept an actor or establish normal-match behavior.

The compute pool loads and warms native sessions and processes at most one
immutable observation batch in flight. Busy ticks are skipped rather than queued.
Main-thread delivery checks match, body, life, kit and a maximum two-tick age;
observation gaps and identity changes reset recurrent memory. Shutdown closes
native sessions after pending inference without submitting new work after the
pool closes. Corrupt metadata and model failures surface as errors. Ordinary
matches use authored control by default; these diagnostics do not accept a model
or establish the human preference gate. The separate load command checks runtime capacity without
accepting the model or enabling ordinary learned play.

The independent learning gate is documented in the feature flags reference above.
Its accepted ONNX bundle must ship with the server image after the human pilot
and all promotion gates pass. Missing Flags
bootstrap and transport outages keep that match authored. A successful false
answer is final for the match; malformed values, missing declared flags and
authorization failures surface as errors.

When enabled, the module loads one accepted bundle from
`rwfbots/learning/accepted/trooper` beneath TheStorm's data folder and validates
and warms it on the compute pool. Loading remains asynchronous; late flag and
load completions cannot enable a finished match or its successor. Only Trooper
combat movement and attack timing use the learned actions. Normal drafting,
difficulty levers, habits, kits, healing, abilities, navigation, objectives,
governor thinning and personality ratings retain their authored paths. Prepared
and committed jumps, climbs, swimming, drops and objective or escape routes
keep authored control even when an enemy is visible. Optional learned footwork
must pass the same terrain checks; jump checks cover arbitrary later steering
within the supported landing envelope. Unsafe tickets remain unapplied and
count as ineligible rather than being silently altered. Skipped
body ticks reset recurrent memory; idle ticks drain retired inference completions.
Diagnostic attachments remain separate and never evaluate this rollout flag.
An enabled flag requires the accepted asset. Exceptional or cancelled flag/model
futures report their cause once and leave learning in `FAILED` for that match.
The failed future is retired so subsequent authored bot ticks continue; the
match does not retry the load. `/sndbots debug learning` reports match state, action availability,
authored-only ticks, pending startup, flag outages, load rejections and inference
deadline, lifecycle and batch counters. The flag change does not publish or
install an artifact.

Payouts are Search and Destroy credits (the economy's `snd_credits`) at the rates in
`snd.yml`'s `rewards` (`domain/reward/Payout`): 10 for a win and 4 for a
loss, plus 1 for each kill up to 5, the total scaled by the human share of the
roster between `botFloor` (0.6) and 1, for any match at least
`minMatchLength` long. Red Warfare itself paid 3 and 1 and nothing per kill. There is no daily cap:
it protected the crystal economy, and credits are a separate currency. A
suicide or a quit (a disconnect or `/snd leave`) while the match is live
forfeits the reward. Red Warfare's AFK rule applies: every combatant is AFK
when the match goes live until their whole-degree yaw or pitch changes while
alive (`AfkWatch`); a human still AFK at the end earns nothing and is charged
2 credits, never more than they hold, and a forfeit clears the mark.

Payouts and charges go through an outbox in `snd_match_player` and the
economy's keyed transfers (`rwf:<matchId>:<uuid>`), so a crash between the
match ending and the transfer moves money exactly once on the next enable; a
charge is found by its key before anything more is taken. Each row names the
currency it settles in, so rows written before Red Warfare had its own
currency still settle in crystals. Bots are never paid.

Bots are optional: the module declares the `BotRoster` port and looks it up
when a countdown starts; the `rwfbots` module provides it. Bots act only
through the `CombatantActions` port, which validates reach, line of sight and
the hit window as it would for a human before acting through the server API.
`MatchView` and `MatchEvents` publish the read model and transitions; other
modules read them through the flattened `rwf.app.view` records (`MatchState`,
`Transition`) and act through `rwf.app.BotActions`, so nothing outside rwf
names an `rwf.domain` type. A bot provider implements `rwf.app.BotBodies` and
publishes `BotRoster.of(bodies)`.

### Lobby

Joining, the countdown and a death before the start all put a
player at the lobby spawn; anyone who leaves the room before the start (by
falling out of it, say) is put back. Nothing hurts there and nothing can be
broken. Display entities dress it, because the schematic carries no block
entities: the rules in front of the north wall, a live match board (map,
players and bots, and the wait or the countdown) in front of the south wall,
in each kit alcove the kit's menu icon with its name and summary, and on the
armory's rotation wall this week's four free kits, one per slot, while the kit
shop is on for anyone present (the wall changes with the week). They are
tagged, never saved with the world, swept and respawned when the lobby opens
and removed on disable, so none is ever duplicated. A boss bar shared by the
humans waiting says how many more players the match needs or counts it down,
the last five seconds and the start show as titles, and the bar goes when the
match goes live, ends, or the player leaves.

Every human in the lobby carries two items: a nether star ("Choose kit") in
the last hotbar slot and red dye ("Leave match") beside it, given on entering
and again after every pick, since equipping empties the inventory. Both are
kit items, so they never leave the match, and the start's equip takes them
away. Right-clicking the star opens `KitMenu`, a read-only 27-slot chest with
one icon per shipped kit (the picked one glints); a click picks that kit
through the same `MatchEvent.PickKit` path as `/snd kit` and closes the menu.
Every click and drag while it is open is cancelled, members may open no other
container, and the menu closes when the match goes live or the player leaves.
The dye leaves through the `/snd leave` path.

### Watch a bot match locally

`bun run rwf:watch` boots a disposable Paper server in Docker with every
shipped module plus `rwf` and `rwfbots`, Citizens and its owned config, the
void `rwf` world and a stand-in for Flags that opens `/snd` to everyone. It
publishes the game port on `127.0.0.1:25565` (offline mode) and runs until
Ctrl-C, which removes the container. Build the jar first.

```bash
bunx turbo run build --filter=@shepherdjerred/the-storm
cd packages/the-storm
bun run rwf:watch --op <your-name>     # --port <n> to use another port
```

Join `localhost` with a 26.3 client, then:

1. `/snd admin showcase 8` starts a bots-only match after a 15 s countdown.
2. `/snd spectate` puts you at the spectator point.
3. `/snd spectate next` follows the next living bot; repeat to cycle.
4. `/snd leave` gives your belongings back; `/sndbots debug` shows the plans.

## Search and Destroy bots (rwfbots)

The `rwfbots` module fills rwf matches with Citizens player NPCs driven by a
pure perception, tactics, team and reflex stack (`rwfbots.domain`). It needs
the Citizens plugin (pinned in `server/plugins.json` and required by
TheStorm's `paper-plugin.yml`) and enables after rwf.

Threading. The main thread runs one 1-tick task (`BotTicker`): it captures a
`WorldSnapshot` from rwf's read model and the live entities (position,
velocity from the tick before, look, health, absorption, armor, held slot,
sprinting, on ground, using an item, invisible, last hurt, bombs, poison, and
the tick's hits, bow shots, eating, fuse clicks and footsteps), publishes it
to the `ThinkLoop`, reads the newest `DecisionBoard`, runs each bot's
`Reflex.tick` and applies the `BodyCommand`s to its body. The `ThinkLoop`
keeps two one-slot mailboxes (`AtomicReference`): the newest snapshot
replaces one not yet consumed, and a CAS flag ensures at most one thinking cycle
runs on core's `ComputePool`. Each cycle uses bounded parallel perception,
team planning, and tactics stages. Asynchronous barriers merge results in stable
order without blocking pool workers. Tactics reads frozen team boards; an ordered
merge resolves competing cover claims before publishing decisions. Search scratch
arrays are reused exclusively by each batch and released when the match retires.
Within tactics, each bounded job claims the next unstarted input when it finishes
its current proposal, keeping its own search scratch arrays throughout. Results
return to original input order before the commit barrier. A failed or rejected
job still waits for every submitted sibling before the cycle can fail or retire;
other jobs may finish more remaining inputs than the fixed partition would have.
The other parallel stages retain their fixed partitions.
Each immutable snapshot indexes combatants by ID while preserving roster order,
so repeated enemy lookups do not scan the entire lobby.
Role assignment prepares all teams before flattening their distinct source-node
distance rows into one parallel batch. Scoring follows the original bot and slot
order after the distance barrier, preserving assignments and random draw order.
Before publishing a retake plan, a separate parallel stage checks its two fuse
workers with their actual planner, health, movement capabilities and perception.
Each team step permits at most four planner evaluations, rotating through
replacement candidates across steps. An uncertified worker becomes a reserve;
screens wait for certified workers rather than all crowding the fuse. A screen
within 8 blocks of a fuse its workers have started, with no enemy in sight,
joins the clicking until three hands are on it (each clicker takes a second off
the defuse). A worker tied up fighting for three seconds hands its fuse on: the
team re-deals at once and the worker's station goes to the next bot. With time
in hand (its route, the nine-second work, five seconds of safety and ten
spare), a worker within 16 blocks of the bomb waits there for two of its
retakers and screens before walking onto the fuse. Fuse timing uses the nav
graph's route costs, which are walking time in ticks. Changes to
an admitted worker's health, movement state or temporary protection trigger an
earlier check. Search scratch belongs exclusively to each batch, and Flight
Recorder spans expose both stage and individual route costs. This query-count
bound does not establish a latency bound; capacity tests still judge the entire
thinking cycle.
Role distances stop at the scoring cap of 128; directed reachability distinguishes
long reachable paths from unreachable targets, which retain their existing
horizontal-distance scoring. Other path queries keep their full search.
Failed tactical destinations are remembered for 100 ticks. An unforced
`TAKE_SLOT` or `HOLD_SLOT` plan for an excluded formation slot yields to recovery
before its search, preserving the original retry deadline. This formation
exclusion does not replace independently selected poison-escape, combat, retreat
or hunt plans. The slot can be retried exactly at expiry; a new failure starts
another cooldown. Forced objective directives bypass this formation exclusion,
and a new life clears remembered destinations.
Each navigation graph owns a derived strongly connected component index. Its
reachability bitsets use at most 8MiB of payload per graph; larger component sets
use exact traversal of the condensed directed graph with exclusive search scratch.
The index is built during graph preparation, including asynchronous runtime map
loading, and retires with the graph. It does not change the navigation artifact
format or retain a separate cache of inactive maps.
Future sprint-jump setup distances reuse the exact original waypoint geometry in
a graph-owned, thread-safe lazy cache with eight bytes per baked LEAP edge.
It retires with the graph and leaves the artifact format, physical travel times
and health costs unchanged. Fall-damage queries read the same node heights and
water landing directly instead of constructing unused jump-launch geometry.
The cycle runs perception (10 Hz), the team step
(about 1 Hz) and tactics (4 Hz) for the bots whose slot is due
(`(tick + slot) % period == 0`), under a line-of-sight ray budget, with a
fresh `SplittableRandom` per bot per job seeded from the match, the bot and
the tick, and publishes an immutable board the main thread reads with one
volatile read. Every decision carries the snapshot tick and the bot's life
epoch; death, teleport, spectating and a landed Rewind bump the epoch, and a
decision from an old life or older than `maxDecisionAgeTicks` degrades (the
path is kept, the aim lock and pending ability dropped, a rethink requested)
rather than being followed blindly. Bodies are resolved from the Citizens NPC
on every call because the entity object is replaced when the skin applies;
the attack-speed base is re-applied on every `NPCSpawnEvent`. All rule
actions (attacks, fuse clicks, arrows, Rewind) go through `rwf.app.BotActions`;
bots never deal damage directly.

Visible melee targets behind movement-blocking cover or at a different height
receive a baked approach route. The reflex controller follows that route until
an unobstructed sword ray can reach the target, then resumes local combat
steering. It keeps aiming at the visible opponent during the approach and does
not spend swing cooldowns against intervening glass. Open, level approaches keep
direct steering. This check does not replace the movement graph's traversal
limits or establish that a straight approach has continuous floor support.

Aggro. A hit tells its victim, and only its victim, who struck it: the
capture's hit cue names the player whose own swing or arrow landed, never the
owner of a summon. Perception places a melee attacker (within 4.5 blocks)
exactly and a shooter within 10% of its range, remembers it at 0.9 confidence
and starts a `Grudge`. Later positions come only from sight, sound and decay.
For seven seconds after the latest hit (`Grudge.WINDOW_TICKS`), `Aggro` makes
the attacker the threat the bot watches, the enemy it fights first unless
another stands in melee range or more than eight blocks nearer, and a reason to
leave a lane. A bow answers an attacker it can see inside its band; a sword
closes only on one within 22 blocks (`Grudge.LEASH`) of where it was first
hit, and the pull lapses once the bot strays that far. Below half health, at a
fuse it is arming, or under a defuse directive (unless the attacker is in melee
range), survival and the objective decide as before. Traces carry `aggro=1`.

Summons. rwf exports its killstreak creatures (`MatchSummons`: attack dogs and
the iron golem, with team, position, motion and health), and the capture puts
them in the snapshot. A summon's blow on a player is heard as the summon's own
`HURT` cue, so its victim's grudge names the creature and never its owner.
Bots see hostile summons by the same sight rules as players. Tactics scores
`RETREAT` up as a hostile golem closes from nine blocks to four (trace
`golemDist`), and fleeing runs from the nearer of the nearest enemy and the
golem. With no player to fight, the reflex layer takes on a summon, the one
that bit the bot first: a dog within the same reach as a player, a golem only
with a bow between six and 16 blocks, or to keep it in view while fleeing it.
Nobody trades sword blows with a golem. A defuser leaves the fuse only for a
summon in melee range, retreating from a golem and fighting a dog. Swings at a
summon go through `BotActions.strikeSummon`, which checks reach and sight like
a human's swing and applies the summons' combat rules.

Name tags. The capture records whether each combatant is sneaking and whether
rwf's scoreboard hides its name tag from enemies (`NameTags`: invisible kits
and worn disguises sit on the hidden team). As the client draws a standing
player's tag through blocks, perception places a standing enemy with a shown tag
exactly, at 0.95 confidence, within 32 blocks and the field of view, even
behind walls. That sighting feeds the bot's own watching, cover, aggro and guard
reactions but stays private: it is never shared as a team callout, board entry
or chat report, and it is never "visible", so targeting and shooting still need
a clear line. A sneaking
enemy shows no tag and is seen at all only within half the awareness radius;
closer than that, sight is unchanged. A Spy's tag reads as an ally until it is
caught.

The `Governor` watches the server's recent tick times (p95) and the bot
sections' own time with hysteresis: level 1 halves the think rates and makes
bots with no human within 48 blocks reflex every other tick; level 2 also
drafts fewer bots next match. It never removes a bot from a running round.

Load. `bun run test:load` (`STORM_E2E_LOAD_CPUS` sets the CPU cap, 4 when
unset) measures 20, 50 and 100 bots against the plan's bars in
`tests/load/load-bars.ts`:

- an added tick p95 of at most 8 ms at 100 bots;
- staleness (the think loop's lag from snapshot to published decision) at a
  p95 of 3 ticks or less;
- no think job longer than a tick while the governor is at level 0.

The age of the decision a bot follows, which `/sndbots debug` calls
staleness, is about `tacticsEveryTicks` (5) by design; it is reported, not
judged. `plugin/modules/sndbots/LOAD.md` holds the historical serial-engine
measurements. The parallel engine requires its own capacity evidence.

The shared platform compute pool reads the required, repository-owned
`compute.yml` once at startup. `maxThreads` accepts integers from 1 through 10;
the shipped ceiling is 4. The actual size is the lesser of that ceiling and
`max(1, JVM available processors - 1)`. Changing it requires a restart and affects
every module using the shared pool. Startup logs report the ceiling, actual
workers and detected processors. Invalid or missing settings stop startup.

`test:capacity` is separate extended local acceptance for 64, 100, 128, 192 and
256 total combatants (one human plus bots), on either `apex-expanse` or
`warlords-castles` selected with `STORM_CAPACITY_MAP`. It caps Docker at 3
CPUs by default with an 8G heap and 10GiB memory, matching the production CPU request
conservatively. `STORM_CAPACITY_CPUS=4`, `6`, `8` or `12` compares larger CPU budgets;
the evidence verifies the exact enforced limit. Production has no CPU limit.
`STORM_CAPACITY_INITIAL_HEAP=1G` selects a smaller initial heap for an explicit
disposable candidate; absent or empty values preserve the 8G initial heap.
Only `1G` and `8G` are accepted. The maximum stays 8G and the container limit
stays 10GiB. Reports record selection provenance and actual JVM initial and
maximum bytes; mismatched declarations and mixed runtime fingerprints cannot
qualify together. This selector does not change production bootstrap settings.
`STORM_CAPACITY_WORKERS` changes only the disposable fixture's startup ceiling;
it must leave at least one of the selected CPUs for Paper. With no override, the
ceiling remains four, clipped to the CPU budget. Explicit comparison pairs are
3 CPUs/2 workers, 4/3, 6/4, 8/6 and 12/10. Evidence verifies the staged setting and
actual worker count from the JVM startup log.
It uses a 90-second baseline, 20-second settling period and
150 seconds of live measurement per size, rearming ordinary matches when
needed. Run each map twice. This does not change shipped match limits or
automatic presets.
The empty lobby prepares and admits the selected map through the ordinary
preparation path before the baseline; the frame-pacing check uses the same
readiness gate before positioning its camera.

Every size must keep each sampled ten-second tick p95 below 50ms and within
8ms of baseline, board lag p95 at most three ticks, governor level zero,
and no complete thinking cycles over 50ms, including queueing and all stage
boundaries. Perception age uses actual observation ticks,
including bots waiting for their first observation: p95 at most five ticks,
maximum ten ticks, and no pending first observations after settling. Heap
and container memory must stay below 90% of their limits. The container
peak includes startup and reset. Results and incremental checkpoints are saved under
`.cache/e2e/capacity/`, including arrival and reset tick windows, startup
telemetry, exact rosters and cleanup. Arrival, settling and reset costs remain
separate from the live measuring window.

`/sndbots debug load reset` returns the current interval and starts the next
one together, preserving think jobs completed across that boundary. The load
harness uses it for continuous sampling; `/sndbots debug reset` starts a fresh
phase without returning the previous interval.

`STORM_CAPACITY_RAY_BUDGET` changes only the disposable fixture's LOS budget
for calibration. `STORM_CAPACITY_PROBE_TOTAL` selects one size for a quick
probe; reports include separate verdicts for each tier, and an incomplete matrix
always fails the full 256-player release verdict. A tier verdict covers one run;
qualification still requires both maps, repetitions and native gameplay checks.
Full acceptance uses the shipped budget and all five sizes. These suites remain outside CI.

`capacity:qualify --manifest <file> --output <new-file>` replays the raw capacity
bars across both maps and two independent repetitions for each CPU/worker pair.
The version-1 manifest names the exact candidate binary, fixture, personality,
bot-configuration and runtime fingerprints, the two map/configuration
identities, and every report path relative to the manifest. Only complete
version-2 reports qualify. The reader checks original run/container/match
identities and measuring intervals, rejects overlapping runs and changed
inputs, and recomputes bars rather than trusting recorded pass labels. It
fingerprints actual server properties while excluding generated comments and
the per-boot `rcon.password` and `management-server-secret` credentials. Enabled
services, TLS, networking and simulation settings remain bound. Missing or empty
inputs fail identity capture; reports with the previous credential-dependent
properties inventory are rejected. JVM argument fingerprints retain argument
boundaries and heap flags, normalizing only the explicit CPU-count flag for
CPU comparisons; unsupported embedded newlines are rejected.
Each live match also retains its frozen host setting and actual installed bot
combat parameters separately from the declared experience. The candidate names
its host difficulty; mismatched bands, incomplete bot inventories and missing
original behavior observations cannot qualify. A Normal-host run supplies no
Hard-host capacity evidence.
Before boot, the disposable capacity profile enables match flow, host settings
and candidate visits in its private feature service and records all RWF flag
readbacks. Other RWF flags remain disabled in this candidate. Reports also bind
the actual authored settings, including style, variety and map and kit pools;
only the per-match random seed may vary between repetitions.
The qualifier reports load qualification separately for each tier and the complete matrix,
then chooses the smallest CPU pair supporting the highest qualified 64, 128 or
256 tier. Its result does not accept deployment: rendered combat, bounded map
loading, survival coexistence, MacBook frame pacing, manual quality and live
rollout remain independent requirements. `test:capacity-tools` exercises these
evidence boundaries without starting Minecraft.
For an incomplete calibration probe only, `STORM_CAPACITY_PROFILE=cpu|alloc|jfr`
captures another 90 seconds after the measuring window and saves
the profile locally under `.cache/e2e/capacity/profiles/`. CPU/allocation modes
use Spark. JFR mode uses Minecraft's native `jfr start/stop` commands and the
host JDK's `jfr` tool; the server image needs no JDK diagnostic executables.
The `storm.BotThink` events identify match generation, snapshot tick, cycle,
preparation, each parallel stage and ordered commit. Batch spans separate queue,
worker wall and thread CPU times; cycle CPU is unavailable because a cycle
crosses threads. Nested `tactics-bot` spans identify each individual proposal,
including recovery planning and ordered-commit conflict retries. Their `botId`
is the match-local combatant number; combine it with generation and snapshot
tick to correlate recorded inputs and decisions. Single-bot `retake-route`
spans also carry that ID; aggregate spans use `-1`. Per-bot wall and CPU times
are included in their enclosing batch or commit, so do not add nested spans to
aggregate durations. Built-in GC and execution samples share the same timeline.
The native recording configuration enables object counting at chunk boundaries,
which can trigger heap-inspection full collections during a long recording as
well as at start and stop. Check GC cause and chunk timing before attributing
those diagnostic pauses to application allocation or heap sizing.
The diagnostic also saves container CPU counters before and after profiling.
Disabled recordings allocate no stage markers or read the timing clock.
Raw JFR files can include JVM environment metadata and stay private; upload only
a sanitized analysis. The evidence labels
this diagnostic mode explicitly; profiled probes cannot establish release
acceptance. Compare clean measuring windows and keep the separate profiler
overhead out of capacity claims.

For a whole-window diagnostic without the native ObjectCount trigger, the
disposable fixture exposes private RCON commands
`storm-fixture-jfr start|status|stop <live-match-uuid> <unique-attempt-uuid>`.
It permits one attempt per server and requires the exact current Live match.
The server thread grants activation after preparation and validates the same
Live binding again after JFR starts; a changed or missing match invalidates the
capture. Starting on a worker cannot be atomic with a match transition, so an
invalidated start may briefly record before cleanup. Such an attempt cannot
report COMPLETE.

One owned worker loads `/flightrecorder-config.jfc` through the server
implementation class and requires SHA256
`7cf2a220574ade30738da8b50b9fc470331331911e84a99abacb06c5857176c9`.
Missing, malformed or different resources fail. The applied settings change
only `jdk.ObjectCount#enabled=false` and `storm.BotThink#enabled=true`.
Existing active or delayed recordings reject activation. A listener retains
later foreign RUNNING observations, and the worker also scans for active or
delayed recordings every 100 ms and before/after export. An observed foreign
recording invalidates the diagnostic; the fixture never stops it. Public JFR
offers no exclusive global recording lock: this cannot prevent a foreign
recording from starting, or observe a delayed recording created and closed
between scans. A foreign recording can combine settings and re-enable
ObjectCount before invalidation is observed. Retain that limit when auditing
the resulting event inventory and pauses.

The worker owns JFR settings, start, stop and all file I/O. It captures at most
300 seconds with a 250 MiB retained-chunk size limit; that JFR limit can exceed
its nominal bound by a chunk and can discard old chunks, so actual file size
and full measurement coverage still need inspection. Files remain private under
`plugins/TheStormFixtures/jfr/<attempt-uuid>/`: original `paper.jfc`,
`applied-settings.txt` and `capture.jfr`. Status includes applied settings,
hashes, actual times and a streamed event inventory. The output directory is
exclusive and cannot be reused.

Explicitly stop the exact attempt, poll until status is COMPLETE with
`workerAlive=false`, copy the closed readable file, and verify its reported
SHA256 **before** removing the server. COMPLETE requires successful explicit
stop after Live validation, CLOSED recording, readable export and worker
termination. Expiry or export failure cannot pass. Destination stop exports
and closes the recording; the fixture does not dump an already closed one.
The server thread never waits for the worker. Unexpected plugin disable marks
an unfinished attempt incomplete and requests asynchronous cleanup, while
still attempting the existing early fixture cleanup. That path cannot
guarantee export or worker termination before the fixture classloader closes.
The worker retains fixture support classes and the server implementation Class
until it exits; it has no Bukkit/plugin instance, product classes or product
callbacks, and uses the platform context classloader. Normal teardown must use
the explicit COMPLETE precondition. This recorder is solely diagnostic:
its reports are excluded from load qualification and production acceptance.

`test:capacity-native` boots the same disposable capacity profile with an
ordinary rendered Minecraft client. It joins a 256-combatant draft by default;
`STORM_CAPACITY_NATIVE_TOTAL` selects 64, 100, 128 or 192 for tier acceptance.
Before connecting the client, its existing fifteen-minute preparation wait reads
the fixture's `candidate-ready <mapId>` boolean: the empty Lobby must have exactly
that unclosed candidate ballot and completed candidate terrain visits. This does
not close the vote or activate navigation; navigation activates after ordinary
voting. The first arrival still receives its ninety-second vote, and the native
draft retains its 120-second admission bound. Timestamped status and candidate
replies remain under `.cache/e2e/capacity-native-preparation/`; the acceptance
receipt links their path and preparation timing. A connected client's failure
captures its status and a screenshot before teardown without replacing the
original failure.
It proves twenty ticks of ordinary forward movement, then observes normal combat
in place instead of holding blind forward input across floating terrain. It waits
for ordinary match completion and requires
the original recording to attribute the human's combat death to a bot, corroborated
by health loss observed in the native client. A passive server observer binds
to that same ordinary match and journals the human's health and absorption
before and after bot hits. Acceptance requires that killer's recorded attack
intent, applied melee or projectile damage, and direct combat death; poison,
environmental deaths and canceled hits that changed no health cannot satisfy
it. The observer never moves or damages a fighter. It also checks bot movement.
After the observer is armed, failures retain its raw timestamped sample and strict
schema/match validation alongside the native failure capture. Empty bot-hit data
alone does not establish an environmental cause of death; the original acceptance
failure remains authoritative if secondary evidence collection fails.
Screenshots, client commands, observations and the original recording remain
under `.cache/e2e/capacity-native/`. Run this on a machine able to launch the
client, separately from the load matrix so client rendering cannot affect its
measurements.

`test:capacity-frame-pacing` measures real renderer callback intervals on
macOS, first in an empty admitted map and then during the selected mixed
roster. It uses the same `STORM_CAPACITY_MAP` and
`STORM_CAPACITY_NATIVE_TOTAL` selectors. Both windows last sixty seconds at
the map's saved spectator viewpoint, with no screenshots or video capture
during timing. Receipts retain every render interval, stalled tail time,
focus and menu state, camera pose, graphics settings, runtime fingerprints
and Mac hardware identity. The comparison rejects changed viewpoints,
settings and client runtimes. Its report remains a measurement rather than
an automatic performance acceptance. Run it separately from server-load
qualification and inspect the resulting frame distribution.

For an already running instrumented client, `bun run client
frame-pacing-start --session <session.json> --args
'{"name":"baseline","durationMs":60000,"targetFrames":36000}'` starts a
bounded timing window; `frame-pacing-status` reads its completion and receipt
path. Video and pacing windows cannot overlap.

Filling a match: the `Director` drafts personalities from
`sndbots/personalities/*.yml` (excluding names held by online humans or already drafted bots),
keeps the most balanceable of a few drafts, freezes competence from the selected
difficulty and recorded seed, and gives
each a kit from its weights over `draft.kits`; a personality whose weights
name none of those kits (its favourites ship later) still drafts and plays one
of them, chosen uniformly. When the drafted personalities are expected to field
fewer than `draft.rangedShare` bow and crossbow kits over the kits on offer,
the draft weights every bow kit up by the smallest factor (at most 16) that
reaches that share; a draft already at or above it is left alone. The draft happens when the countdown starts, but
rwf walks the drafted bots into the lobby one by one, a seeded 1 to 8 seconds
apart (`rwf.domain.lobby.Arrivals`, squeezed into the first half of the
countdown so all are in before the start; personalities with the
`late_to_everything` quirk come last), each with the usual join message;
bots still on their way are released if the countdown stops. Ratings are
OpenSkill; after a match with a result every team goes
through one update and each bot's record (matches, wins, kills, deaths,
plants, defuses, mu, sigma, last seen) is written to
`sndbots_personality_stats`. Humans play at the default rating.
Ratings still influence roster balance; ordinary difficulty no longer weakens
bots to target a human win rate. Personality variation stays within the
selected competence floor and remains fixed throughout the match. Controlled
legacy diagnostics retain their explicitly selected baseline profiles.

Configuration and content under `server/owned/plugins/TheStorm`:

- `sndbots.yml`: think rates, governor thresholds, the lever curve table
  (pinned to `Lever.java`), the kits bots may draft, the LOS ray budget,
  trace recording and bot chat (`chat:`, below).
- `sndbots/personalities/<id>.yml`: the personas (see its README): about
  512, spread across twelve archetypes (rusher, lurker, sniper,
  bomb diver, anchor, flanker, support, duelist, hunter, turtle, troll,
  tactician) and five skill bands. Play differs through the style, role,
  kit and lever values the generator derives from the archetype, and
  through the archetype itself (see Team play below). Each persona also
  carries a voice, chat lines per moment (plus pre-match lobby small talk),
  quirks, rivals and a bio, authored in `scripts/bots/enrichment/`; bot chat
  speaks the match and lobby lines, and three quirks also act in play.
- `snd/lobby/nav.sndnav`: the lobby's baked navigation, its places (spawn,
  team sides, kit alcoves, balcony) as sites; required, so a missing or
  unusable one stops the module (`NavFiles.loadLobby`, checked by
  `LobbyNav.problems`).
- `snd/maps/<id>/nav.sndnav`: the map's baked navigation artifact
  (`NavCodec` format, from the `rwfmap` tool), next to `map.yml` and
  `blocks.schem`. Its `blocksSha256` must equal the map's `blocksSha256`;
  the module compares them when the match chooses the map and runs that map
  humans-only, with a logged error, when the artifact is missing, corrupt,
  unplayable or baked from other blocks.

Bot chat. `BotChat` (`adapter.paper`) subscribes to rwf's `MatchEvents`,
reads each transition as chat moments (`app.ChatMoments`: a bot walking into
the lobby, the match going live, a death with its killer, a bomb finishing arming or being defused, the
end with its winner; bomb names as players read them, such as `Blue Team's
bomb` or `the nuke`) and hands them to one pure, seeded
`domain.chat.ChatDirector` per match, from its lobby to its end, which picks
who says which line and when. In the lobby a bot may greet as it walks in;
`HeardLines`, a chat tap, hands a human's Global or Team line there to the
director on the main thread and one bot may answer (a greet for a greeting such as hi, hey or o/,
a `lobby` line otherwise); idle time brings `lobby` small talk or a taunt at
a rival who is there too; and once, in the countdown's last 10 seconds, a bot
may remark on it. Lobby lines name no team (there are none yet), so lines
with `{team}` wait for the match. The director proposes greetings, kill/death
responses, plant/defuse calls, last-survivor calls, end lines and idle taunts.
Its authored-line eligibility includes `recentDeathSeconds`; physical typing
and delivery are checked separately against the current body and life. Each roll is
`chances.<moment>` times the personality's verbosity factor, small archetype
leanings (trolls taunt 2.5x, tacticians 0.25x), tone tags (loud or quiet
tags 1.25x or 0.75x) and chat quirks (`blames_lag`, `good_sport`,
`says_sorry`, `celebrates_early`, `loves_nuke`, `narrates`,
`calls_everything`), times `rivalBoost` for a kill, death or taunt aimed at a
rival or, for `holds_grudges`, at whoever last killed the bot; capped at 1. A
bot with `always_gg` always proposes a win or loss line, preferring one that
says gg; it still obeys delivery limits. The director's `botCooldownSeconds`,
`minGapMillis`, `maxLinesPerWindow`, `windowSeconds`, reaction range and
`maxDelayMillis` control proposals, and a line is not repeated within a match.
Proposals more than four seconds ahead are discarded. `SpeechControl` owns
final delivery: casual Global chat allows one line per 20 seconds and one per
bot per 45 seconds; tactical Team chat allows two sightings per team per 15
seconds and one per bot per 15 seconds. Urgent team calls go first: four lines
per team per 15 seconds, sightings included, and four seconds between a bot's
team lines. Identical text in the same channel/team is deduplicated for 12
seconds, and a call a teammate made about the same place (by name or within 16
blocks) is dropped for 10 seconds for a sighting and 20 for anything else. Placeholders are filled
with names as players see them (`{victim}`, `{killer}`, `{team}` as `Red
Team`, `{bomb}`). Each accepted proposal waits 400–900 ms, then takes
5–9 Unicode code points per second to type, clamped to 0.8–4 seconds. A typing
bot stops voluntary movement, attacks and item use, cancelling active drawing
or eating. Nearby teammates within 24 blocks and line of sight see a `typing…`
indicator; enemies and unassigned lobby viewers do not. Immediate danger,
recent injury, fuse work, shield commitment or horn casting cancel typing;
an urgent team call (below) is a few words a player types even mid-fight, so
danger and injury do not cancel it.
Death, departure, a changed life/phase, disabling chat or switching the flag
off clears unfinished speech and indicators. A completed line goes through
the chat module's `NpcChat`, so it
passes the same mutes, filters and repeat limits as a player's and respects
hidden channels and ignores: team calls (a plant, a defuse, the last of a
team) in Team chat, which only the bot's team hears, everything else in
Global, in the channel's format with the `✦` marker after the name and, once
teams exist, a `●` in the team colour before it. Either way only the human
players in the rwf world hear it (members and watchers, never the bot bodies
or anyone elsewhere), and no NPC line is relayed to Discord. A line chat
refuses is dropped. A tactical bot report reaches teammates' decision memory
only after its spoken line is successfully delivered.

Team calls. Besides sightings, each team's `TeamCallouts` (`domain.team`)
watches its bombs, its bots' decisions and its support slots and calls each
objective moment once, as it begins: the enemy arming the own bomb, the own
bomb lit (retake), a lit fuse with 15 seconds left and nobody on it (a
defuse), a bot making for an enemy bomb or the own fuse within 24 blocks
(planting or defusing; a free teammate calls it once the worker's hands are on
the fuse), a bot sent to cover an arming human or to help one in a fight, and
a bot stuck losing a fight (help). `Places` names spots as players do,
because the maps name no regions: `red bomb`, `the nuke` or `blue base` near
a bomb or a spawn, else the side of the map (`red side`, `mid`) with a compass
word when off the line between the bases (`west mid`). A sighting within 16
blocks of a human teammate is addressed to them with where it is from where
they look (`Alex, one behind you!`); among a bot's sightings, and across the
team's pending reports, those nearest a human or where they are heading are
called first. `CalloutLines` words each call short in the speaker's voice: a
terse or quiet personality says the fewest words, a loud one ends with `!`, a
lowercase style types in lowercase. A bot stops to type an urgent call even on
its way somewhere, as a player would, but not while working a fuse. Warden listening-post
reports are automatic device observations. A new context is a new `ChatMoment`
with its own line pool and the same delivery limits.

`adapter.remote.FlagsChatGate` evaluates the independent managed chat gate off
the main thread. `SndBotsPaper` wires its refresh loop into the chat director;
the settings, targeting and environment values are in the feature flags
reference above. `scripts/check-managed-flags.ts` checks the client's keys
against `packages/feature-flags` in the `lint:ts` task.

Lobby life. Before the match the bots act like players waiting for it.
`LobbyTicker` (`adapter.paper`, driven by `BotTicker` while rwf's phase is
lobby or countdown) gives each bot a `KitPlan` as it walks in: it picks a
first kit, then makes 0 to 3 switches at least 5 s apart through the same
`BotActions.pickKit` path humans use, the last switch always to the kit the
director drafted, so balance never changes (eager temperaments switch more;
a bot with no time left just picks its drafted kit). Twice a second the
lobby goes to the `LobbyLoop` (`app`), which runs the pure
`domain.lobby.LobbyLife` planner for every bot on the compute pool, seeded
per match, bot and tick: wander to a random cell, walk up to someone (a
human, a rival, anyone) and stop 1.5 to 4 blocks short facing them, browse
the alcove of the next kit it will switch to, look around, tap sneak (often
the first thing a bot does is walk up to a human and tap sneak at them, the
Minecraft hello), hop, or hang out at a side of the room it favours.
`LobbyTemperament` weighs those from the archetype (trolls jump, sneak and
crowd people; tacticians browse kits and stand still; supports walk up to
others), the voice (chatty bots seek company) and the quirks
(`crouch_spam`, `bunny_hops`, `spins`). Walks follow the lobby's baked nav
graph, and `LobbySteering` turns each plan into the same `BodyCommand`s
(move, jump up steps, look, sneak) the match's reflexes use. Nothing can be
hurt in the lobby. When the match goes live the lobby loop stops and the
think loop takes over.

Team play. Every couple of seconds the team step deals a `Playbook`: one
slot per living bot for the team's strategy, at least four blocks apart.
Lane and flank slots sit at the team's push along their lane, which starts
halfway to the enemy bomb and moves further up with every deal once the line
has formed up. While a teammate sees an enemy close by the push holds, unless
the team leads the fight by two and a quarter; any hold moves on after ten
seconds, so an even stalemate still advances a bound at a time. The planter
holds its place on the line until the push is far enough up, it is the last
one alive or the bomb is right there. Every ninth place past the first of a
large team is another planter on a side lane (one per nine bots). A team that
outnumbers an enemy down to its last two, or outnumbers it two to one, closes
the round out: the push goes all the way, and the playbook becomes a plant
rush with escorts, one anchor and sweeping pairs hunting the latest
sightings. TURTLE is drawn for at most one team in four; outside it at
most one bot of eight anchors. RUSH puts the planter up the middle with a
two-escort wedge behind it and the side lanes and flanks screening; SPLIT
sends the planter and an escort down one lane and a pair with a flank down
the other; TURTLE spreads anchors over distinct approaches to the own bomb
with overwatch and a planter round the far lane; HUNT sends sweeping pairs
towards the latest sightings. Lanes come from the baked approach routes plus
wide lanes forced through points either side of the straight line, which is
what spreads a team on an open map such as the training yard. The strategy
names the objective, so the nuke is played for, not walked into because it
is nearest. Slots go to bots by the Hungarian algorithm over archetype, role
and kit fit, path distance and a bonus for the slot already held, so
assignments stick. Tactics then take and hold the slot (ARM targets an unlit
bomb for the plant slot, a bot beside an unwatched bomb or the last survivor).
Human teammates are looked after (`HumanSupport`): a deal turns a few of the
playbook's least important slots (lane, flank, overwatch and sweep, and for
an urgent call the planter's escorts; never the planter, anchors or a retake)
into escort slots that move beside a human. A human arming an enemy bomb (or
guarding it within 8 blocks as it burns down), or
with an enemy seen near them, gets up to two of the bots within 40 blocks,
who cover them and, as escorts, click the fuse with them; otherwise each
human in a team of at least four bots keeps one bot's company. Support is at
most a third of the team and four slots, a bot further than 40 blocks pays for
a support slot, and a human who starts arming or meets an enemy is dealt
support at once rather than at the next periodic deal.
Unfinished lane, flank and sweep assignments stay committed through distant sightings,
cover stops and the gaps between movement bounds. Close contact, recent damage,
survival and defusing can interrupt them; an established fight continues, and
reaching the slot or becoming the last survivor releases the assignment.
A bot at its slot watches its angle and makes room for nearby teammates.
Once an enemy the bot saw itself is within 24 blocks it moves up from cover to cover, and
within 12 pairs alternate mover and holder; it holds its slot from cover,
claiming cover on the blackboard so teammates do not share it. At most two
bots chase one enemy unless it is nearly dead; bows keep their kit's band
(longbow and snipers 15 to 30 blocks), reach their assigned team position along
its lane when that position fits the band, then shoot from the edge of cover. A
sword in sight is held at 8 blocks or more: closer, the archer backs off drawing
and shoots as it goes, and only within 4 blocks takes out its own sword
(`BowSpacing`); the
Rewind kit uses its clock only when a model of rwf's Rewind ability says it
is ready and lands away from the threat. A kit whose shots spend arrows (a
crossbow, or a bow without Infinity) reads its arrow count each tick. Below 10
arrows it takes enemies within 8 blocks with its sword and looses only sure
shots: inside the range where one aim-error deviation misses by a block (10 to
30 blocks), on a target that is not sprint-strafing, or after three seconds in
sight (`ArrowEconomy`). Below 24, with no enemy in sight within 20 blocks and no
fuse, bomb or plant slot to see to, it walks onto the cell of a landed,
pick-up-allowed arrow within 12 blocks so the server's touch picks it up
(`Resupply`). A swordsman charging an archer it sees drawing, 6 to 30 blocks
off, weaves: legs 27 degrees off its line flip every 6 to 9 ticks and a
reaction time after each shot, never towards a drop (`Weave`). In a melee a bot
reads the ground behind itself along the push of its enemy's next blow (6 blocks
for an enemy who can sprint): with a drop there it leans in rather than backing
off, and circles to the side that keeps ground behind it, while it presses an
enemy whose back is within a plain blow of a drop (`EdgeFooting`). A combat step
may come down off a rail or a ledge up to two blocks high. In a sword fight a
bot presses in to the 2.6 to 2.9 block band and holds inside it rather than
backing out, sprinting for sprint hits, and gives ground only when at 30% health
or less, outnumbered within 6 blocks, or crowded by a teammate
(`MeleePressure`). It fights an enemy within 3.5 blocks before one the think step
chose further off, faces an enemy within 3.5 blocks that it sees, or felt or
heard in the last second, whatever path it walks, stops eating for one, and
swings back a reaction time after a blow. Every path a bot walks pays a per-bot
penalty per block of each primitive: seeded noise over patches of the map, a
toll on teammates' current paths and one for leaving its lane. Long jumps pay
for their full distance, so they cannot evade those costs by skipping intermediate
graph nodes. Teammates with one goal still take different ways. Formation steering
uses the playbook's slot spacing while accounting for closing teammates.
Archetypes bend the utilities, the decision temperature and
the fighting range, and add a push to the aggression lever at the draft;
`crouch_spam`, `late_to_everything`, `loves_nuke` and `bunny_hops` act in play.

`/sndbots debug [bot]` (`thestorm.rwfbots.admin`) prints the governor level,
think and staleness percentiles, the board counters and every bot's plan, or
one bot's levers, decision and refusals. `/sndbots debug slots` lists each
team's objective and every bot's slot, and draws them for the sender for ten
seconds: a dust ring at each slot and a trail along each bot's route, in team
colours.

`/sndbots debug load` returns compact interval measurements, including the
perception age of living bots, board lag, peak governor level, slow-job count
and heap peak. `/sndbots debug reset` starts a new measuring interval. Perception
is served oldest first with stable slot ties, including initial perceptions;
one perception larger than the LOS budget is allowed to prevent starvation.

`bun run rwf:trails <recording.gz> --out <trails.png>` draws a match recording
from above: every combatant's path, solid until first contact (the first
landed sword blow or death), with each team's nearest-teammate distance before
first contact and over the first 20 s. The full-lane suite keeps its
recordings under `.cache/e2e/rwf/<matchId>/`.

Decision traces: with `traces.enabled`, every think step appends one
tab-separated `decision` line (tick, bot, epoch, softmax option, plan label,
temperature, draw, quantized features, top utilities, path length, then the
decided option, why the requested route failed, how it was recovered, the
bot's feet, its fall distance and whether it stood on ground) to
`plugins/TheStorm/rwfbots-traces/<matchId>.gz`, written off the main thread;
lines past `queueCapacity` are dropped and counted. The movement columns are
diagnostics only and are not part of the replay hash.

When a route fails, tactics records the goal as blocked and substitutes a
`RECOVER` step to an adjacent node, routed from the same node the failed route
started at. If that step cannot be routed either, the bot walks straight back
to its nearest node, so a failed route never leaves a bot standing while any
node is in reach. A bot is stranded where no spawn's or bomb's approach can be
reached the way its body moves: a body that may not sprint takes no sprint
jumps, so a pocket only sprint jumps lead out of strands it. Spawns alone are
not enough on maps whose spawns are ledges every route drops off (cors-path).
A bot hanging on a climb that reaches none of them (vines that hang under an
island into the void) lets go instead, and one stranded anywhere else (a pool
the graph has no exit from) swims through it to the nearest bank at most a block
above the water that leads home and climbs out, as a player does (a stair's half
step above the water cannot be climbed out onto). Cover is never chosen in water
or in such a sink. A drop into a pocket only sprint jumps lead out of costs a
route 64 walked blocks on top of its time. `RECOVER` is never scored
or drawn and earns no commitment bonus. A bot body that has stood on solid ground for two ticks has its fall
distance cleared, and the router treats a grounded body as landed: an NPC body
does not refresh vanilla's collision on-ground flag while standing still, so a
landed fall could otherwise be planned as a fatal drop indefinitely.

Holding is a patrol, not a statue (`Patrol`): a bot holding a slot, a retake
point, or a hunt or fight with nothing to chase, with no enemy in sight, moves
between reachable posts around its hold (1.5 to 3.5 blocks out from a slot, which
it holds within 4 blocks, and up to 4 otherwise), never the same post twice in a
row, lingering 2 to 5 s at each by its patience. It stands
still to shoot a visible enemy, when sneaking as the last of its team, and for
deliberate holds (`HOLD_ANGLE` at a late start or a pending elimination).

A route ends on the node its goal snaps to, so a slot point in the air or over
a ledge is reached from the nearest node instead of being walked at for the
plan's whole life. `FrozenWatch` tells a frozen bot from a deliberate hold: a
bot that has stood within 0.15 blocks and 2 degrees of one spot for 8 s while
its decision sends it somewhere is frozen, unless it is eating or drawing, its
route failed and recovery is handling it, or it works a fuse within reach (its
decision still carries the route to the bomb's approach). `BotTicker` logs a
frozen bot at WARN, with its option and plan, the route's length and end, its
last body command, last movement problem and last stuck state, and the think
loop drops its plan and blocks the plan's goal for 5 s, so it rethinks or
recovers. The warning repeats every 8 s the bot stays frozen.

The body's last movement gate (`MovementSafety`, read against live terrain by
`MovementTerrain`) follows vanilla where the graph's primitives meet real
blocks. A body is grounded when its centre or any footprint corner rests on a
block top, and floor support comes from blocks' actual collision boxes, so a
stair's low step, a slab and a block edge hold it. A walk climbs ledges up to
vanilla's 0.6 step height and finds its floor on top of the step; a walk whose
target lies more than a step below is taken as a drop when its flight is clear
and its landing safe; touching a ceiling or a floor is not colliding with it.
To or from a ladder, vine or other climbable, a refused straight move takes a
two-leg way (rise or sink, then step across; or step across, then climb or
drop), and swims and climbs may turn along one axis and then the other to round
a block corner. Level diagonal walks between two climbable cells through a
corner that holds nothing are left out of routes. As in vanilla, a body holds
onto a ladder or vine only while climbing or sneaking; otherwise it slides down.
A walk may cross a point where only part of its footprint is on a block (a
one-block walkway, blocks touching at a corner) but must end fully supported,
and a refused walk leaves an airborne body's momentum alone. A drop whose flight
clips a low ceiling or a stair is taken when a body walking down the steps,
half a block at a time, stays clear, rounding a stair turn or column corner
along one axis and then the other when the straight line cuts through it. When a body still refuses or
stalls on a step, `/sndbots debug` shows a snapshot of its state and the first
check that refused the step.

`bun run bots:match --map <id> --count <n> --output <dir>` plays one bots-only
showcase on that map in a disposable server and keeps its trace and recording;
`bun run bots:stuck <trace.gz>` reports, per bot, time spent standing still
while not holding on purpose, decisions without a path, option flip-flops,
route failures and recoveries.

`bun run bots:archery <recording.rwfrec.gz | directory>...` is the archers'
report card. For everyone on a bow, crossbow or trident kit it prints minutes
alive, shots (`J` rows), shots per minute alive, projectile hits on enemies
(`E … hit` rows) and accuracy, with team, match and per-kit totals; `--json`
prints the same as JSON. Bots on an Infinity bow alive at least a minute are
judged: at least one arrow on an enemy, `MIN_SHOTS_PER_MINUTE` and
`MIN_ACCURACY` in `scripts/bots/archery-report.ts`, which also records the
evidence behind each bar. Limited-ammunition kits and humans are reported, not
judged. The command exits 1 when a judged bot fails, so it can gate a bot
experiment run with `bots:match`, and 2 when a recording predates hit rows (it
has no `capabilities` row naming `hits`) and a bot's hits are unknown. Whether a kit's ammunition is unlimited comes from
the kit book: `RangedKitsTest` checks that
`plugin/modules/snd/src/test/resources/rwf-ranged-kits.json` matches it.
Shots cover bow and crossbow arrows only; thrown tridents write no `J` row,
though their hits are recorded.

## Error reporting

The tsmc deployment supplies `THESTORM_ERRORS_DSN` to the plugin. When set,
The Storm reports uncaught server exceptions and owned error logs, including
MCBridge failures, to the first-party Errors service with the plugin release
and environment. An event keeps the full messages, the cause chain, the stack,
what was logged and by which logger, and a `location` tag naming the code that
failed. `ErrorScrubber` removes credentials and cuts text to 8 KiB; requests,
breadcrumbs and every user field except the ID are never sent. Delivery runs
asynchronously and unavailable
reporting must not stop gameplay; local sandboxes without a DSN retain their
normal logs.
Errors carry failures, not health: tick time, lag, kicks and world travel are
Prometheus metrics (see "Game health metrics" below).

## Product metrics

The plugin's `core.analytics.ProductAnalytics` port records human sessions,
AFK-adjusted playtime and successful feature interactions. Gameplay modules
receive it through `ModuleContext`; tests explicitly use the disabled port or
a recording test implementation. Keep event properties bounded and free of
chat, arguments, locations and credentials. Minecraft UUID and player name are
the intentionally named identity.

Collection is boot-scoped behind the default-off managed flag
`the-storm-analytics-enabled` (`the-storm` namespace, beta and production
overrides enabled).
Bootstrap uses `ANALYTICS_INGEST_URL`, `ANALYTICS_WRITE_TOKEN` and
`FLAGS_DEPLOYMENT`, supplied from the analytics registry by homelab CDK8s.
Missing or invalid bootstrap and failed flag evaluation leave collection off.
SQLite owns event-driven session checkpoints and the outgoing event queue.
Gameplay transitions and interactions advance playtime and trigger delivery;
disconnect closure runs after gameplay quit handlers. Delivery uses asynchronous
HTTP; network failure cannot block gameplay, and shutdown leaves unsent events
durable for the next enabled boot.

The analytics stack no longer declares the private product-metrics dashboard, so
a later apply destroys it with the rest of that stack's analytics objects.
Each completed world change of a human is a `world_changed` game event with
bucketed worlds, cause, declared route and anomaly; see the `stats` section below.
Interval events are the source for time sums; session-end totals only measure
completed session length. All aggregates deduplicate stable event IDs and
exclude beta captures. See the wiki's analytics explanation for accounting
semantics and live acceptance.

## Player and gameplay analytics (`stats`)

The `stats` module (`StatsModule`, configured by `server/owned/plugins/TheStorm/stats.yml`)
tracks human player sessions, world/mode intervals, survival PvP/PvE combat, connection bounces,
and progression snapshots across economy, towns, skills, tracks, quests, Mob Arena, and Search and
Destroy. Citizens NPCs are excluded from every session, combat, and snapshot surface.

- `/stats` displays live online humans, total tracked players, and a clickable link to the
  configured `publicUrl` (`https://stats.ts-mc.net`).
- `/stats <player>` (and `/stats player <player>`) queries SQLite asynchronously off Paper's main
  thread and displays first/last seen timestamps, active and connected playtime, session count,
  survival PvP K/D, mob kills, and the player's web profile link.
- Joining players' peer `InetAddress` (populated by `mc-router` PROXY protocol on `tsmc`) is
  resolved in-memory against a bundled offline RIR allocation table
  (`plugin/modules/stats/src/main/resources/geoip-rir.bin.gz`, refreshed via
  `bun run stats:refresh-geoip` and loaded off-thread via `ComputePool` during module startup) into
  `(countryCode, countryName)` on `session_started`; private/CGNAT/loopback peers are ignored and
  raw IP addresses are never stored or exported.
- When `STORM_STATS_INGEST_URL` and `STORM_STATS_INGEST_TOKEN` are set and the managed flag
  `the-storm-stats-export-enabled` evaluates true, queued outbox events and latest snapshots are
  exported in bounded HTTP batches (`../storm-stats/contracts/ingest-v1.json`) on virtual threads.
  When both variables are unset, `stats` runs in local-only mode. Ordinary outbox events are capped
  at 5,000; staff journal events and finished arena runs are retained until acknowledged. storm-stats refuses a whole batch when any field breaks its schema, and names
  the invalid events. The exporter moves those to `stats_outbox_quarantine` with the reason, logs
  them once, and sends the rest; each server start queues them again. An invalid snapshot or batch
  field still stalls ingest. `IngestContractTest`
  therefore serializes sample snapshot batches to `../storm-stats/contracts/ingest-samples.json`,
  which storm-stats parses with its Zod schemas; after a deliberate wire change, rerun that test with
  `STORM_STATS_UPDATE_SAMPLES=1` to rewrite the fixture, then format it with `bunx oxfmt`.
- Every finished arena run is exported with each human fighter's own numbers, from the arena
  module's `ArenaRuns`. In the Colosseum a kill is the last hit, a death ends the fighter's run,
  and crystals and vaults are the payouts and daily bonuses that were confirmed. In Settlement and
  Rustworks a kill is an enemy the fighter was paid a bounty for, so several fighters can share one,
  and a death is a down nobody revived. XP there is the permanent XP credited during the run; no
  crystals are paid. A survival run also says how it ended (`left`: the arena
  emptied and the last one out was alive; `fallen`: any other finish with nobody standing, such as
  a fallen teammate still waiting for the next round) and which districts opened, and each fighter's row what they
  earned, spent and bought, and what caused their deaths. Emeralds given to a teammate are not
  spent, and a runic cache pull counts once its emeralds can no longer be refunded. A cause is the
  enemy's wave name (`cave-spider`), or the kind of damage (`fall`), never a place. A run keeps one
  id however often it is sent. Survival runs stay queued until storm-stats answers
  `arenaRunDetails: true`, and the 5,000-event cap never drops a finished run.
  Fighters who leave or disconnect keep what they did. Stopped runs, survival practice runs and
  fighters who never reached the first wave are not exported.
- Safety decisions, Grim findings, Essentials moderation actions (kicks, bans, unbans and warnings) and chat mute history are exported
  from their game journals. Existing retained records are backfilled with durable per-source cursors;
  source-specific account-reset markers remove corresponding replicas. Older removed mute history
  is unavailable. Export starts only after the authenticated Stats ingest capability endpoint
  confirms support; older or unreachable receivers leave source history in place for retry. Large
  Safety records are split into bounded chunks for transport and reassembled at the destination.
- Exported names come from the stats module's own records. A player it never
  saw join is named from what other modules stored (core, essentials, economy,
  skills, Search and Destroy, Mob Arena and shop records, then the legacy
  roster); the most recently written name wins. Naming never adds a player to
  the export.
- Public statistics cover the reopened server. Shops imported from older maps do
  not count as current shops, though trades made in them do, and the town
  directory leaves out towns in historical custody, with or without land.
  Stargate networks keep their town names. In-game commands and advancements
  are unchanged.
- Survival mining samples count diamond and deepslate diamond ore and other broken blocks, with
  estimated active time from consecutive breaks capped at 30 seconds per gap. Samples flush every
  10 seconds and on player quit or normal shutdown; an abrupt stop can lose the current interval.
  Observed player-placed diamond ore is excluded while its placement is remembered, but the
  placement cache is bounded and does not survive a restart, so provenance is incomplete. Arena,
  RWF, creative players and non-human actors are excluded. These figures are review signals, not
  evidence that a player cheated.
- Every player snapshot carries `resources`: lifetime early-game counts (food, logs, crafting
  tables, cobblestone, stone pickaxes, coal, iron, smelted iron, iron pickaxes, diamonds, bed
  sleeps, block interactions) tallied from vanilla `picked_up`, `crafted` and `custom` statistics.
  `domain.ResourceGroups` owns the keys, and both the live reader and the saved
  `stats/<uuid>.json` backfill reader tally through it. Food never counts `used`, so eating the
  starter kit is not finding food. `resources` is null only when vanilla statistics are unreadable.
- Snapshots also carry `journey.leftSpawnAt`: the first time a player is seen in survival play in a
  survival world (`world`, `frontier`, `map2`, `skylands`, the Nether or the End) outside Spawn Town,
  the `spawn` admin region in `towns.yml`, which towns publishes as `core.world.SpawnTown`. Arena,
  RWF and creative play never count. Joining players are tracked in `stats_player_journey`; online
  players without a departure are checked every 5 seconds and the first departure is stored once.
  `journey` is null for players never observed while tracking ran, such as players last seen before
  it shipped, and when the towns module is disabled.
- Every player snapshot carries `skinTextureHash`: the lowercase-hex hash (16 to 64 characters, 64
  today) from the player's Mojang skin URL `http(s)://textures.minecraft.net/texture/<hash>`
  (`domain.SkinTextureHash`; anything else, including uppercase, is null). `null` is a normal state
  meaning "no custom skin known": default Steve/Alex skin, an unresolved profile, or a Bedrock
  player without a skin; the site draws a generated avatar for it. Online snapshots read the
  profile Paper already holds (`getPlayerProfile().getTextures().getSkin()`, no network, main-thread
  safe). The last observed value is kept in `stats_player_skin` (written off-thread whenever an
  online snapshot sees a different value) so offline and backfill snapshots keep it. Each backfill
  cycle (every 6 hours) then asks the Mojang session server about offline Java players with no
  stored hash, through `adapter.http.MojangSkinResolver`: one lookup at a time, 2 seconds apart, at
  most 100 per cycle, never on the main thread. Every attempt is stored in
  `skin_lookup_attempted_ms`, so an account that cannot resolve (deleted, no profile) or has no
  custom skin is retried at most every 7 days; Floodgate (Bedrock) UUIDs are never asked about. A
  429 stops the cycle (the player that hit it is remembered), a 5xx or any unexpected failure also
  stops it (not remembered), and each cycle logs one INFO summary line.
- When `GrimAC` is enabled, `ConnectionFunnelListener` observes pre-play handshake, login, and
  configuration packets through GrimAC's shaded PacketEvents (ignoring `STATUS` pings) and logs a
  structured `conn-drop` line for every pre-play disconnect (exact stage, client protocol/version,
  claimed UUID kind, target host, last configuration packet, and sanitized disconnect reason).
  Authenticated configuration-phase drops (`CONFIGURATION_DROP`) are also recorded as
  `connection_bounce` events (`other` category) without duplicating `AsyncPlayerPreLoginEvent`
  bounces.
- A kick's `connection_bounce` keeps Paper's kick cause (`kickCause`, such as
  `INVALID_PLAYER_MOVEMENT`, `FLYING_PLAYER`, `SPAM` or `TIMEOUT`) and a `context`: platform,
  client version and brand, ping, world and position, the last teleport, and recent evidence
  (attack attempts, damage, respawn, rule-breaking move packets, and the namespaces of the
  client's plugin channels, which name its mods). The `session-quit` log line repeats them, and a
  `TIMEOUT` kick ends the session as `timeout` rather than `kick`. When `GrimAC` is enabled,
  `MoveAnomalyListener` watches move packets through its PacketEvents and logs a `move-anomaly`
  line (at most five per connection) for each packet that breaks one of the two rules behind
  vanilla's "Invalid move player packet received" kick: a NaN position or non-finite rotation, or
  a second position packet before the client's tick-end packet. The line names the rule, the
  decoded values, and the client's brand and channels.
- `WorldChangeListener` records every completed world change of a human as a `world_change` event:
  world buckets, Paper's teleport cause (or `respawn`), the `core.world.TravelRoute` a travel
  feature declared through `core.world.TravelIntents` just before teleporting (essentials kinds,
  the travel hub, Stargates), and the saved Nether origin (`core.world.NetherOrigins`).
  `domain.WorldChanges` flags a Nether portal to an overworld other than the saved origin, a portal
  exit with no saved origin, and survival-overworld entry from survival play without a declared
  route, respawn or End exit. Each change is also a `world_changed` product analytics event; an
  unexpected one writes a `world-change-unexpected` console line with both positions for Loki.
  Plugin teleports that declare no route, such as staff commands and Multiverse, read as
  `plugin` with no route.
- Protection refusals are counted, never logged per event, in `core.protection.ProtectionDenials`,
  once each and by the rule that fired. Towns' `DenialCounts` counts every refusal it tells a player
  about (`Notices.denied`). A refused pickup (a claim's `private_pickup` flag, or someone else's
  kept drop) counts once per denial cooldown for each player and item block. A stopped item move
  (a claim `border`, or a lock's `other_owner`, `no_placer` or `other_placer`) counts once per 5
  minutes for each container pair and reason. Every 5 minutes the gained counts go to storm-stats as
  one `protection_denials` event. Reason `cancelled` is no longer recorded; storm-stats keeps it so
  earlier builds' batches and rows stay valid.
- Gameplay totals are counted through `core.counters.GameCounters`, by subkey and world, with no
  player or position. To add one, add a `GameCounter` constant with its subkey limit, call
  `declare(counter, subkeys)` when the module enables, and call `add(counter, subkey, world)` on the
  main thread. Subkeys must come from code or server content, never from players or player-chosen
  names. An undeclared subkey, or one past the limit, is counted as `other`, adds to
  `thestorm_game_counters_folded_total`, and logs one warning per counter. `GameCounterExport`
  saves counts by hour every 10 seconds and on shutdown; an abrupt stop can lose the last 10
  seconds. Every 5 minutes it queues them for storm-stats, if the capability endpoint accepts
  `gameCounters`. Otherwise they stay in `stats_counter_pending` and go out later.
- Stargate trips on public networks are counted as `from>to`. Trips on private and town networks
  are all counted as `private`, so no one's gate movements are kept. A gate is `g` plus a short hash of its ID
  (`mechanics.app.StargateCounterKeys`), and a World Gate trip is `from>world:<world>`. A pair is
  declared when first travelled. Pairs past the first 512 are counted as `other`.
- Every gameplay total leaves out NPCs and staff in vanish (`GameCounters.countable`). Elevator
  rides and switches, light switches included, are `mechanic_uses`. `skill_abilities` counts each ability
  that starts. `spell_hits` counts a cast once when its first blow lands through `Harm` (per-player
  casts are already in the stats snapshot). A shove with no damage, such as Gust, is a blow. Spells
  that never strike through `Harm` (Swap, Banish, Snare and other movement, trap and help spells)
  never count, nor do the retaliation of a defensive buff or a summoned creature's own attacks.
- World activity leaves out NPCs and staff in vanish too. `blocks` counts `placed` and `broken` by
  world with no block type; WorldEdit and arena resets fire no player event, so they are not in it.
  `dragon_fights` counts `started` (the first blow a player lands on a dragon) and `won` (that
  dragon dies). `distance_metres` is read from vanilla's movement statistics every 30 seconds, on
  leaving a world and on quitting, so nothing runs as players move. `creative_visits` counts visits
  that open, not ones resumed after a reconnect; blocks placed there are `blocks` in `creative`.
  Structures found are not counted: the game has no cheap per-structure signal.
- Town, skill, mining, shop and yearly-event details go to storm-stats through `DetailsExport`. Each
  kind is a `DetailStream` in `stats.app.details` whose reader returns everything known now; only
  changed rows are queued, and each server start or `/reset` sends everything once more. Readers that still
  return `notCollected()` are marked `PLUG-IN POINT` and send nothing. `/reset` is sent as
  `player_reset`, ahead of any newer detail.

### Game health metrics

When `THESTORM_METRICS_BIND` (`host:port`) is set, the stats module serves Prometheus text at
`GET /metrics` from a JDK HTTP server on virtual threads. It never touches the main thread: a
15-second main-thread task (`MetricsSampler`, reusing `ServerHealthSampler`) publishes TPS, tick
times (avg, p50, p95, max over the last 100 ticks), players, per-world chunks and entities and
online pings, and the endpoint reads that copy. `thestorm_health_sample_age_seconds` grows while
the main thread is stalled. Kicks by `PlayerKickEvent.Cause`, [forgiven kicks](#forgiven-kicks) by
cause and exemption, keepalive timeouts, world changes and protection refusals are counters in core's `core.metrics.GameMetrics`, which any module can
register with; every registered counter is exported, including Flags evaluation failures by reason
and attempt and chat Stage-2 outcomes by decision and category. Production sets the variable in
`packages/homelab/src/cdk8s/src/resources/argo-applications/games/minecraft-tsmc.ts`; local
servers and tests leave it unset, so several servers can share a host. The game-health alerts
(`rules/games/minecraft-tsmc.ts` under the homelab monitoring rules) cover tick time, TPS,
keepalive-timeout spikes, a stalled main thread, and `TsmcMetricsTargetDown` when a ready server's
`/metrics` scrape fails or is missing; all stay quiet while the StatefulSet is scaled to zero.

## Automaton war demo

`plugin/modules/war` runs a demo war for a town, captured chunk by chunk, with Search and Destroy's
bots fighting on both sides. It drives them through `sndbots.app.battle`, which the `battlebots`
module provides without needing `snd`. Both modules are off in the shipped `config.yml` and on in the
`storm-dev` sandbox. `war.yml` holds the rules and the battlefield, which is Asterism from the
February 2016 world archive.

1. Download and unpack `asterism-2016-02.zip` from the world archive. Copy it without `playerdata`
   and `stats`.
2. Run `toolkit mc sandbox up --profile storm-dev --world-dir <absolute path>`. Start the daemon with
   `MC_SANDBOX_MEMORY=6G`; the default 2 GB has not been tried.
3. Mapping the town takes about a minute after boot. The log says `war: mapped` when it is done.
4. As an operator, run `/battle demo attack|defend|watch [size] [gear]`, and `/battle demo stop` to
   end it. The log reports the war every ten seconds.
5. To time attackers alone, run `/battle demo drill [size]`, from the console too. Nobody defends the
   town, and the log and the sender are told how long taking it took.

Attackers win by holding enough chunks, or as soon as the defenders have no automatons left, whoever
else still defends. Explosions hurt both sides; swords and ordinary arrows only the other. A satchel
costs `arms.explosives.tnt.base` TNT and a bomb arrow that times its potency squared, unless `free` is
on, as it is for the demo.

Water, lava, sand and gravel move during a battle. Before one, the module copies the battlefield and a
margin around it; nothing outside that copy may change, and water stops at its edge. Afterwards it
compares every block with the copy and puts back what differs, with chests' contents and signs' text,
over a few seconds. It looks again until nothing differs, and says so in the log. The next battle waits
for that, and a server that stops does it all at once. A server that crashes loses the copy, so keep the
original world directory.

Animals, villagers and vehicles on that ground take no harm during a battle. Blocks that will not stay
put back are logged, and the next battle's copy has what they were before, not what it finds.
