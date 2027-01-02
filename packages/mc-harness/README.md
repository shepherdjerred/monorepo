# @shepherdjerred/mc-harness

Runtime behind `toolkit mc`: disposable Minecraft sandboxes, the typed client
for the MCBridge Paper plugin, and the session daemon that holds them.

Set the non-secret bootstrap variable `TOOLKIT_MC_INSTANCE` to a lowercase label
such as `skylands-towers` when another worktree owns the default daemon. Use the
same value for every command in that session. Each named instance has its own
socket, daemon state, sandbox records, runs and journal under
`~/.toolkit/mc/instances/<label>/`; downloaded artifacts remain shared in
`~/.toolkit/mc/cache`. Names accept 1–32 lowercase letters, digits and hyphens,
starting with a letter. Empty or absent selects the original default instance;
invalid names fail before connecting. A stop or sandbox cleanup reaches only
the selected instance. Worktree identity checks still apply within each instance.

Local `paper` and `storm-dev` sandboxes accept `--world-dir /absolute/saved/world`.
The source must contain native `level.dat` and no links or special files. The
provider copies it into the stopped Docker container before the first boot;
the source remains untouched. Existing saved terrain takes precedence over the
`--world` choice. Cluster and published-image profiles reject host world inputs.

Kept sandboxes survive daemon shutdown and TTL expiry. A stopped Docker
container is still reaped as unavailable, so export private saves while Paper
is running with saving held, or copy them before stopping the container.
For a local Docker restart, stop the owning daemon first; after restart the
provider discovers the current loopback port bindings instead of using stale
published ports. Native automated clients use VSync off and a 30 FPS cap so
an occluded macOS display cannot stall their first rendered frame.

## Layout

| Path                        | What it is                                                                                      |
| --------------------------- | ----------------------------------------------------------------------------------------------- |
| `src/protocol/`             | Zod-only contracts: the MCBridge wire API, daemon IPC, paths, protocol version                  |
| `src/bridge/client.ts`      | `BridgeClient` — bearer-authenticated, every response validated against the contract            |
| `src/pins.ts`               | Pinned itzg image, Paper 26.3 build and plugin jars (url + sha256, as server/plugins.json)      |
| `src/providers/docker/`     | Docker CLI wrapper, reusable Paper-container helpers, and the Docker sandbox provider           |
| `src/providers/kubernetes/` | Cluster sandbox provider: scoped kubectl, pod manifest, port-forward supervisor                 |
| `src/sandbox/`              | Sandbox records (0600, hold secrets), profiles, staging, and the provider contract              |
| `src/playtest/`             | Scenario API (`define.ts`), the per-run child process, expectations and run reports             |
| `src/target.ts`             | `Target`: one server the harness acts on (bridge client + log tail)                             |
| `src/live/`                 | Live tsmc: cluster status, port-forward, write guard, journal and undo                          |
| `src/files/`                | Read-only `/data` access over `docker exec` / scoped `kubectl exec` (`toolkit mc files`)        |
| `src/daemon/`               | Unix-socket daemon: idle TTL, JSONL logs, sandbox lifecycle, target, playtest and client routes |
| `src/protocol/build.ts`     | Build workspace files, the op log and manifest schemas (shared with toolkit `--record`)         |
| `src/build/`                | `toolkit mc build` CLI: capture, canvas, compile, run, render, lint, replay, promote, undo      |
| `playtests/`                | The harness smoke scenario                                                                      |
| `evals/`                    | Agent eval suite (Codex/Claude tasks, graders, runner); manual, see `evals/README.md`           |

`toolkit` is compiled to a single binary and may import only `src/protocol/*`;
an architecture boundary keeps that directory free of daemon, provider, and
bridge-client code. The-storm's E2E harness reuses `providers/docker/` for its
own Paper container.

## Bridge contract

`src/protocol/bridge.ts` mirrors MCBridge (`packages/the-storm/plugin/bridge`).
Routes live under `/v1` and require `Authorization: Bearer <MC_BRIDGE_TOKEN>`;
schemas are strict so plugin/harness skew fails as a `contract` error instead of
a misread field. Event reads are oldest-first and accept at most 500 events per
page; live log tails paginate those bounded pages to cover the 2,000-event ring
window. Region reads return a palette plus base64 little-endian uint32 indices
in YZX order.

## Sandboxes

The `paper` profile boots the pinned image with Paper 26.3, WorldEdit, Citizens
(test actors), and the repo-built `MCBridge.jar` (build it with
`mise exec -- gradle -p packages/the-storm/plugin :bridge:assemble`). The pinned
Paper jar and plugin jars are downloaded once on the host (sha256-verified)
and seeded into the container, which runs the jar as `TYPE=CUSTOM`; the
`PAPER` type would call the PaperMC API on every boot. Once Paperclip's warm
cache under `~/.toolkit/mc/cache/paperclip` holds the patched Mojang jar,
server bootstrap needs no downloads. Plugins such as Citizens may still
download their declared runtime libraries. Named instances share verified jar
downloads, but keep writable Paperclip directories under
`~/.toolkit/mc/cache/instances/<instance>/paperclip` so concurrent daemons
cannot extract into one another's boot files. Worlds are
`flat` or `void`. Game (25565), RCON (25575), and bridge (25580) ports are
published on `127.0.0.1` only. The per-sandbox bridge token and RCON password
are generated at create time and stored only in
`~/.toolkit/mc/sandboxes/<id>/record.json`; IPC responses carry a summary
without them.

Containers carry `mc-harness.*` labels (sandbox id, profile, expiry, owner,
keep). The daemon reaps expired and exited sandboxes on start, before each
create, and every 30 seconds while it runs, and removes non-kept sandboxes when
it shuts down. Retained real-map containers recreate their loopback admission
proxy when a new daemon adopts them, and persist the new game endpoint before
reporting ready. The socket server, idle TTL, state file and the PID identity
check behind `toolkit mc daemon stop` come from `@shepherdjerred/unix-socket-daemon`:
a stale state file whose PID now belongs to another process is cleaned up
without signalling it. Creates are
serialized because boots share the Paperclip warm cache under
`~/.toolkit/mc/cache`.

### Cluster sandboxes

`--provider kubernetes` (or a `storm-prod` / `storm-candidate` profile, which
default to it) runs the sandbox as a pod in the homelab's `mc-sandbox`
namespace. Every call is `kubectl --context <mcKubeContext> --as
system:serviceaccount:mc-sandbox:mc-harness -n mc-sandbox`, so the namespace's
RBAC bounds what the harness can do; `mcKubeContext` (env `MC_KUBE_CONTEXT` or
`~/.toolkit/config.toml`) defaults to `admin@torvalds` and is never inferred
from kubectl's current context.

A host that must not hold admin credentials sets `mcKubeIdentity = "direct"`
and `mcKubeConfig` to an absolute kubeconfig path (env `MC_KUBE_IDENTITY`,
`MC_KUBE_CONFIG`). Calls then use that file instead of `--as`. The first call
runs `kubectl auth whoami` and refuses any identity other than
`mc-sandbox:mc-harness`, so an admin kubeconfig never works in this mode.

The pod (`src/providers/kubernetes/pod-manifest.ts`) is built to pass the
namespace's admission policy: harness labels and an expiry annotation,
`activeDeadlineSeconds` at the TTL plus ten minutes (at most 8 h, so the
cluster kills a forgotten pod even without the daemon), `batch-low` priority on
the CI node, bounded requests and limits on every container, `emptyDir`
volumes only, Pod Security "restricted", and digest-pinned images. Profiles
that stage plugins get a `stage` init container: the provider copies the staged
`/plugins` tree and `/data` seed files in with `kubectl cp`, then touches a
ready file. The game, RCON and bridge ports reach the laptop through a
supervised `kubectl port-forward` that restarts with backoff and is re-attached
(with new local ports) after a daemon restart. Reaping reads the pods' expiry
annotations; records whose pod disappeared are dropped.

`storm-prod` and `storm-candidate` boot `docker.io/shepherdjerred/the-storm-server`
at Delivery's exact accepted release or latest qualified candidate with fixture
credentials. `--artifact-file original-artifact.json` supplies an explicit frozen
original ArtifactVersion instead. An absent accepted release is an error;
the candidate never substitutes for production acceptance.
The image bakes Paper, every plugin, and owned config; the harness stages
a config overlay that enables the local gameplay modules (`safety`, `shops`,
`mechanics`, `essentials`, `world`, `qol`, and the dev modules), plus
`skylands` when the image's frozen config lists it (older images predate it),
while disabling RWF, which requires the provisioned `rwf` world and production
recording salt. Docker and Kubernetes mount the overlay at the config file path,
leaving the image's baked plugins visible. The overlay uses a clearly fake RWF
salt and does not copy production world or plugin data. Both profiles set an unreachable Flags
bootstrap (`FLAGS_URL=http://127.0.0.1:9`, `FLAGS_DEPLOYMENT=minecraft/tsmc`), so
flag-gated rollouts fail closed in the disposable world. The
image must bake MCBridge; earlier images never answer the bridge health check.

Published profiles freeze `server/owned/plugins/TheStorm/config.yml` from the
original image artifact's immutable source revision, matching the Dockerfile's
copy into `/plugins`. The daemon verifies the source identity and file checksum
before creating its overlay. Future qualified images require no Git digest
snapshot update. The historical `storm-image-configs.json` remains an immutable
test fixture; unknown images without explicit frozen configuration and missing
required modules fail. Kubernetes admission still intersects the requested
digest with exact candidate/accepted originals frozen into the published root
chart; a newer image may wait for the next root release.
Production upgrades and their preservation evidence are owned by Delivery.

The locally built `TheStormFixtures.jar` also prepares the named worlds and
geometry a fresh volume requires. Both providers mount it as a single file,
preserving the image's baked plugin tree. Build it with
`bunx turbo run build --filter=@shepherdjerred/the-storm` before starting either profile.

The `storm-dev` profile adds the locally built `TheStorm.jar` (build it with
`bunx turbo run build --filter=@shepherdjerred/the-storm`), the plugins
its `paper-plugin.yml` requires (LuckPerms, CoreProtect, Multiverse; Citizens
is already staged), `TheStormFixtures.jar` to prepare the protected arena worlds,
and the inert local Flags bootstrap required during plugin startup
(`FLAGS_URL=http://127.0.0.1:9`, `FLAGS_DEPLOYMENT=minecraft/tsmc`). Rollout checks
therefore fail closed without requiring credentials or a running Flags service,
the repository-owned TheStorm and Citizens config with
only the economy, mail, chat, tracks, skylands, towns, tickets, settings, returning, battlebots, war, and creative
modules on (skylands generates the `skylands` claim world towns requires; agent,
discord and world need external services), and `TheStormMechanicsE2E.jar`, which runs the production
mechanics module and builds its bridge and super-push fixtures at x 400-415.

The repository-owned TheStorm directory carries files Git does not hold: the
Search and Destroy bots' baked navigation meshes, named by sha256 in `snd/nav-manifest.json`.
Staging checks each one against the manifest and, when any is absent or
different, runs The Storm's `maps:fetch-nav` before copying. A mesh the store
cannot serve stops sandbox creation.

## Actors

With Citizens installed, MCBridge exposes `/v1/actors`: player NPCs in a
private in-memory Citizens registry that keep their own chunk loaded and
vanish when the bridge stops. They never join, so they are absent from
`/v1/players` and fire no `PlayerJoinEvent`. Without Citizens the routes answer
`unsupported` and `/v1/info` omits the `citizens` capability. Verified on
Paper 26.3 with Citizens 2.0.44:

| Action    | Mechanism                                                           | Observed                                                    |
| --------- | ------------------------------------------------------------------- | ----------------------------------------------------------- |
| `goto`    | Citizens navigator; completes on arrival, cancelled on timeout      | arrives; unreachable targets time out                       |
| `command` | `PlayerCommandPreprocessEvent`, then `performCommand`               | `command` event; op commands run                            |
| `chat`    | `Player#chat`                                                       | `AsyncChatEvent` (`chat` event)                             |
| `break`   | `Player#breakBlock`                                                 | `BlockBreakEvent`; survival drops the item                  |
| `place`   | set block with physics, `BlockPlaceEvent`, revert when cancelled    | `BlockPlaceEvent`; redstone updates                         |
| `use`     | `PlayerInteractEvent` (`RIGHT_CLICK_BLOCK`, hand) + vanilla toggles | levers power lamps, doors open both halves, buttons release |
| `use`     | held minecart on a rail: spawn the cart, `EntityPlaceEvent`         | cart on the rail; removed when cancelled                    |
| `attack`  | `LivingEntity#attack`                                               | `EntityDamageByEntityEvent` (`damage` event)                |

Actors ignore dropped items unless spawned with `pickupItems: true` (CLI
`--pickup-items`); then they pick up what they touch like a player, firing
`PlayerAttemptPickupItemEvent`, so pickup protection can be playtested. The default stays off so loose drops do not
change other scenarios' inventories.

Citizens discards messages sent to an actor, so scenarios assert on world state
and the event stream. A `use` that a listener denies still answers `ok: true`:
plugins also cancel clicks they handled (Storm's sign mechanisms do). Flows that
need a real client (dialogs, join, chat rendering) use the real client below
or the-storm's E2E suite.

## Real client

`toolkit mc client` runs the-storm's Fabric preview client
(`packages/the-storm/client`, Minecraft 26.3) against a sandbox. The daemon
owns each client: it spawns `mise exec -- gradle runClient` from the
repository with a private bootstrap (control socket, artifacts dir, server
address) and a throwaway game dir, waits until the player is in the world,
then speaks the client's newline-delimited JSON protocol for `status`, `look`,
`close` (dismiss the current screen),
`move` (the protocol's `input`), `hotbar`, `use`, `attack`, `release`,
`command`, and `capture`. The harness never imports the-storm; it only starts
the process.

Sandbox client starts accept `--ready-timeout <seconds>` from 1 to 1800
(default 300). Gradle reuses its project cache across launches of the same
client name in the same worktree and daemon instance.

|          | Citizens actor (`toolkit mc actor`)          | Real client (`toolkit mc client`)                             |
| -------- | -------------------------------------------- | ------------------------------------------------------------- |
| Is       | Server-side NPC driven through MCBridge      | A rendered game client that joins over the network            |
| Joins    | Never (no `PlayerJoinEvent`, not in players) | Yes, as an offline-mode player named with `--name`            |
| Acts by  | Server API calls (`place`, `break`, `goto`)  | Keyboard-style input on the crosshair, as a player would      |
| Sees     | Observation JSON                             | `capture` screenshots of the rendered frame plus `status`     |
| Cost     | Milliseconds; any number; headless           | ~15–30s to join, a JVM each; needs a desktop session and Java |
| Targets  | Sandboxes and live (guarded)                 | Sandboxes; authenticated XiguaJerred on live                  |
| Best for | Scripted playtests, block-level assertions   | What players see: HUD, dialogs, rendering, client-side flows  |

Sandbox clients accept a `127.0.0.1` server, which matches Docker sandboxes
and cluster sandboxes (through the daemon's port-forward). `--op` and
`--game-mode` apply through the bridge console after it joins. Stopping a
sandbox stops its clients, and so does stopping the daemon. Each session writes
`client.log`, `commands.jsonl`, and captures under
`~/.toolkit/mc/clients/<name>-<started>/`; `capture --out f.png` copies the PNG
out. Verify world effects with `toolkit mc region read` rather than trusting a
screenshot alone.

On a disposable sandbox, `toolkit mc cmd --console-log <command>` queues a
command on the server console. Use `toolkit mc logs` on the same target to
read replies that arrive after asynchronous work. Existing sandboxes created
without a console pipe need to be recreated to use this option.

Ordinary `toolkit mc client start --target live --reason "Inspect spawn"`
uses the dedicated StormControl Prism instance and its restricted control surface.
Adding `--account XiguaJerred` explicitly selects the documentation capture
launcher, which uses an isolated temporary Prism instance and the guarded capture
routes. Both use the existing signed-in account on macOS:

```bash
toolkit mc client start --target live --account XiguaJerred --reason "TSMC documentation capture" --json
toolkit mc client status --name XiguaJerred --json
toolkit mc client screen-inspect --name XiguaJerred --json
toolkit mc client messages --name XiguaJerred --args '{"since":0}' --json
```

The daemon builds the client and owns an isolated temporary Prism instance,
its display-awake lease, logs, and shutdown. The regular Prism instance and
account store stay intact. It refuses to replace an already-connected account.
The temporary instance uses the client's staged Minecraft, Fabric and mod pins;
it does not require a pre-existing user instance named after the game version.
Repeating start reuses a healthy owned session on the same target. Live start
requires the explicit account and reason, resolves the registered MCBridge
credential, and grants no permissions or game mode. Vault credentials never
reach the daemon or game process. The legacy `bun run client live` command
delegates here; its session routes through the daemon rather than a direct
live control socket.

Rich actions accept validated JSON with `--args`. `screen-inspect` returns visible
widget IDs and a revision; `screen-activate` rejects stale IDs/revisions.
`messages` returns a bounded cursor-based history. `pan` smoothly turns the
camera over a bounded number of ticks. Container clicks require the observed
container/state IDs. Live world interactions use a capture scene's declared
footprint, snapshot, reason, and journal. Only the verified controlled player's
presence is exempted for native interactions; other humans stay protected.
WorldEdit and terrain restoration still refuse any player inside their box.

`clear-overlays` clears visible chat and recipe notifications for a capture;
the private `messages` history remains available for assertions. The isolated
camera profile uses a larger interface scale. Scene screenshots wait for fresh
rendered frames and a completed hand swing, and aimed interactions wait for a
fresh raycast. Sneaking interactions wait for the player's crouching pose.
Terrain readiness includes Minecraft's world loading handshake. Native use and
attack actions refuse to predict an interaction before that handshake completes.

## Documentation capture

### Review the current docs catalog

```bash
toolkit mc capture suite audit tsmc
toolkit mc capture suite review tsmc
toolkit mc capture suite review tsmc --scenario cooking --out /tmp/cooking-review
toolkit mc capture suite audit tsmc --shot cooking-pot
```

These commands read the current `ts-mc-docs` public assets without starting
Minecraft or accessing S3. Both print JSON to stdout and return a nonzero status
for audit failures. Review prints its output directory and `index.html` path;
open that file to inspect the portable gallery, captions, alt text, original and
annotated media, and playable videos. PNG contact sheets and `inventory.json`
cover every selected still and video samples at the first, middle, last, and
annotation midpoint frames. Duplicate sample frames are omitted.

The default report directory is private under `$TOOLKIT_MC_DIRECTORY/reviews`
(normally `~/.toolkit/mc/reviews`). `--out` must name a new or empty directory.
Reports copy only public media and generated previews. Review reports include
audit issues and omit shots that fail validation; they must not be mistaken for
a complete successful catalog when the command exits nonzero.

Audit checks declared outputs, public manifests, authored captions/alt text and
annotation geometry, dimensions, clip timing, legacy alias bytes, and full-catalog
documentation coverage. Native frame completeness and step-marker alignment are
verified by the existing capture/render pipeline. Composition, annotation
placement, and usefulness still require visual inspection.

For a gameplay change, edit its scene and presentation, then run the existing
`suite run tsmc --runtime worktree --fixture <sha256> --shot <name>` command.
For captions or annotations alone, edit the presentation and use
`suite render <run-id> --shot <name>` to reuse saved frames. Both continue to
update docs assets automatically. Finish with `suite review tsmc --shot <name>`
and `suite audit tsmc --shot <name>`, inspect the repository diff, and use the
full-catalog audit before committing.

Capture progress goes to stderr, with phase timings, scenario counts, and video
retention frame counts. The JSON result on stdout and campaign checkpoints keep
their existing contracts. Use the resumable driver below for full regeneration;
resume a failed campaign rather than restarting its completed batches.

### Reproducible suites

The checked-in [TSMC suite](../the-storm/tools/captures/suite.ts) composes typed
gameplay scenes with separately editable presentation files. Enumerate the
authored outputs before choosing a full run or a narrow selection:

```bash
toolkit mc capture suite list tsmc
toolkit mc capture suite check tsmc --shot cooking-pot
toolkit mc capture suite check tsmc --docs ts-mc-docs
toolkit mc capture suite run tsmc --runtime worktree --scenario cooking
toolkit mc capture suite run tsmc --runtime worktree --fixture <sha256>
toolkit mc capture suite run tsmc --runtime saved:<run-id> --shot cooking-pot
toolkit mc capture suite replay <run-id>
toolkit mc capture suite render <run-id> --shot cooking-pot
```

Use `siteMode: "natural"` to snapshot the copied terrain before a scene prepares
its own fixtures. Use fresh isolation when earlier fixtures would alter that
baseline: buried grass, for example, can decay under a temporary floor.
Command examples can leave the terrain intact. Mechanism fixtures use only
their declared footprint and grass ground; choose a real, inspected venue with
useful surroundings. `siteMode: "preserve"` retains the fresh-server mode for
existing native venues. The multiplayer-list preset loads the production MOTD
module and server icon, and refuses captures unless both are visible in the
successful native ping response.

`--scenario` also accepts comma-separated IDs, such as `cooking,sorting`.
The selection retains authored order and refuses duplicate or unknown IDs.

For the entire TSMC catalog, use the resumable driver with an existing fixture:

```bash
toolkit run --env SEAWEEDFS_S3_ACCESS_KEY_ID,SEAWEEDFS_S3_SECRET_ACCESS_KEY -- bun packages/the-storm/tools/captures/regenerate.ts --fixture <sha256>
toolkit run --env SEAWEEDFS_S3_ACCESS_KEY_ID,SEAWEEDFS_S3_SECRET_ACCESS_KEY -- bun packages/the-storm/tools/captures/regenerate.ts --fixture <sha256> --verify-replay
toolkit run --env SEAWEEDFS_S3_ACCESS_KEY_ID,SEAWEEDFS_S3_SECRET_ACCESS_KEY -- bun packages/the-storm/tools/captures/regenerate.ts --resume <campaign-id>
toolkit run --env SEAWEEDFS_S3_ACCESS_KEY_ID,SEAWEEDFS_S3_SECRET_ACCESS_KEY -- bun packages/the-storm/tools/captures/regenerate.ts --replay <campaign-id> --fresh
```

The driver groups shared mechanics into batches of at most four, followed by one
batch per fresh scenario. Successful batches keep their private S3 run records and publish
their selected outputs. An atomic local checkpoint under
`$TOOLKIT_MC_DIRECTORY/campaigns` records each completed batch; a failed batch
remains pending. Resume skips completed batches and reuses the first batch's
immutable runtime and terrain. Capturing edited recipes requires a new campaign. Commit media
only after the entire campaign and visual review pass.

Complete campaign manifests are content-addressed and indexed privately in S3.
`--verify-replay` captures the full catalog and then replays all fresh scenarios
from its saved inputs in the same credentialed process. It returns the completed
replay campaign, whose `replay` field identifies the full capture campaign. If
replay fails, resume its reported checkpoint with `--resume <replay-id>`.
Replay follows the retained catalog even if current recipes have changed, and
restores each batch's own saved rollout decisions; `--fresh` selects the
fresh scenarios, while omitting it replays every batch. The driver refuses
concurrent runs of the same campaign. After an interrupted process, confirm it
has stopped before removing its reported stale `.lock` directory. Partial
campaign checkpoints remain local to the capture host.

By default, `run` flushes saved live terrain, takes a CSI snapshot, and reads a
read-only disposable clone. An explicit `--fixture <sha256>` reuses an already
retained private S3 fixture and requires its terrain patches to match the suite
exactly. This supports editing recipes against a fixed map without live-server
or Kubernetes access. Both paths retain the selected runtime and verify every
restored blob. A fresh export crops native region, entity and POI records to
the suite's padded patches. Every required terrain column must already exist;
missing terrain, corrupt NBT and mismatched chunk coordinates fail the export.

`check --docs ts-mc-docs` reconciles the complete suite with the public media
inventory, including legacy screenshots and demos that are no longer embedded.
It fails with the exact URLs that still lack a producer; a filtered shot does
not hide gaps elsewhere in the catalog. Optional `legacyOutputs` entries map
`{ shot, path }` to an existing `/screenshots/<name>.webp` or `/demos/<name>.mp4`
URL. Successful runs and annotation rerenders update aliases only for selected
shots, using the verified plain image/video derivative. Previous legacy bytes
are retained privately under `legacy-before`; unrelated files remain untouched.
Native world settings and datapacks accompany the crop. Player files, plugin
databases, session locks and credentials stay outside the fixture.

Suites declare a verified main-world `bootstrap` landing point inside the retained
padded terrain. The disposable server uses it for returning and first-time players.

Prerequisites are an awake live server, a token-enabled interactive harness for
the guarded save command, operator Kubernetes access, Docker, Java/Gradle,
the native client prerequisites below, `gitleaks`, and the authenticated
`seaweedfs` AWS CLI profile. The homelab release must provision the private
`the-storm-capture-fixtures` bucket and `mc-capture-fixture` StorageClass first.
The source claim is fixed to `minecraft-tsmc/datadir-minecraft-tsmc-0`.

Each run starts an isolated daemon from its selected source checkout, then
owns a disposable real-map server and genuine local clients. The camera is
`XiguaJerred`; scenario-declared helpers use distinct local identities. Its
`TOOLKIT_MC_DIRECTORY` bootstrap gives the worker a private socket, state,
cache and Docker ownership scope. Interactive daemons and their sandboxes
remain independently owned.

Ordinary scenarios share a server and use the restored demonstration bench.
Use `isolation: "fresh"` for progression, inventory-body transitions, or other
state that belongs to a new database. Each fresh scenario gets a new server and
only its declared helpers. `siteMode: "preserve"` retains the imported venue
instead of clearing a bench; it requires fresh isolation. The suite stops every
owned server successfully before archiving or publishing any result.

An optional `arrivalCommand`, such as `creative` or `rwf join`, enters the
scenario's world through its normal player command before camera placement.
Preserved venues may declare `interactionSites` for additional worlds visited
during the flow. Each site must fit a retained terrain patch; interactions use
the current world's declared box and still enforce the native crosshair bounds.
Local right-clicks on NPC player bodies and armed TNT entities require their
complete bounding box to fit the fixture. Live entity interactions remain refused.

`clientUi: "server-list"` is a separate fresh scenario with one still. It verifies
the connected camera's identity and real-map origin, opens Minecraft's multiplayer
screen, waits for fresh rendered frames and a successful ping to that exact server,
then captures the menu. It does not require terrain readiness after disconnecting.

Module-owned documentation data can be prepared through `capture-prepare` for an
owned connected local client; the daemon refuses live targets. Mail's neutral
`capture-mail-fixture.json` supplies both the recipe and the module's durable
delivery producer. Its screenshots claim a real queued reward through `/mail`,
and the assertions verify the selected items and exclusive choice. This data stays
in the fresh sandbox database and never enters the map fixture or public media.

Preview clients size their physical framebuffer from the neutral docs-video
contract, keeping screenshots and clips at 1280×720 on ordinary and Retina
displays. Scenes can set native `gui-scale` from 1 through 4 to keep longer
dialogs readable; the neutral client UI contract validates the same bounds in
the harness and native client. Imported world registration disables Multiverse
spawn adjustment, preserving authored offsets such as seasonal reward doors.

Local helper clients can set `frame-cap` from 30 through 120 FPS to reserve
rendering capacity for a recording client. Recording brings its window forward
and requires focus throughout capture; every video still passes the strict
30 FPS frame check.

`worktree` builds and retains the current server, bridge and client artifacts,
Git revision, source patch, untracked source, and pinned Paper/plugin jars.
Source inputs pass secret scanning before retention.
Custom suites must live under a retained source root, such as
`packages/the-storm/tools/captures/`. Working-copy runs refuse changes outside
those roots before building; commit shared-package changes first. Generated
`ts-mc-docs` files are outputs and do not enter the runtime archive.
Saved runtime restoration
uses a detached checkout; the original Git revision must remain available in
the local repository. The pinned container image, Bun packages, Gradle and
client/Mojang dependencies still require their registries or local caches.

Live boolean rollout decisions are recorded once per request identity through
a local reader. Replay restores those decisions and refuses unrecorded ones.
On macOS the reader binds loopback through Docker Desktop's host routing.
On Linux it binds Docker's default IPv4 bridge gateway; the sandbox maps
`host.docker.internal` through Docker's `host-gateway` route. The listener
does not bind every host interface.
It reuses the saved terrain and runtime without another production export.
`render` uses retained raw frames with the current presentation metadata and
starts neither Minecraft nor a rollout reader. Video annotations can anchor to
recorded step names with `atStep` and relative `startMs`/`endMs` offsets.
Run indexes retain the suite's repository-relative source path, so custom suites
replay from their saved checkout and render from their current presentation files.
Regeneration preserves existing annotated download links. A recovery command
returns a failing status while restoration remains unfinished.

Raw captures, terrain, source inputs and run indexes live as SHA-256 addressed
objects in the private bucket. Uploads and downloads verify their bytes; run
indexes publish only after every selected scenario succeeds and its inputs
are retained. Successful publication replaces the stable `public/media/<name>`
assets and generated docs figures. Previous assets remain in the private run
directory for recovery. Review the rendered results and repository diff before
committing. A filtered shot still executes the scenario's complete gameplay.
If the native recorder misses a real-time frame, the suite discards that owned
session and retakes the entire scenario once on a pristine map. The rejected
clip remains failed in its private journal, and the replacement must pass the
same frame-completeness checks. Gameplay failures, disposal failures, and a
second missed frame stop the campaign without publishing its assets.

Exceptions clean up owned clients, the local server, the export pod, clone PVC
and snapshot. Hard interruption leaves an export receipt under
`~/.toolkit/mc/suite-exports/`; recover that exact receipt with:

```bash
toolkit mc capture suite recover-export <export-id>
```

Recovery verifies the receipt, resource label and Kubernetes UID before each
deletion. Inspect an interrupted worker with its private
`TOOLKIT_MC_DIRECTORY` and use the normal daemon shutdown command in that
namespace. Never use a global sandbox shutdown to clean up a suite.

### Individual scenes and live observations

Scenes default-export `defineCaptureScene` from `capture/define.ts`. Examples
live in `packages/the-storm/tools/captures/scenes/`: inventory, cooking pot,
bank, owner shop test, elevator, moving bridge, and private Stargates. Setup
declares the complete bounds, inspectors, and an outside staging point.
Author assertions against inventory, exact blocks, messages received after
the action, and observed arrival rather than successful command dispatch.
The owner shop example tests the owner's supported access mode. The separate
customer scene uses a second genuine client and verifies both players' balances
and inventory transfers before restoring them.

Stateful scenes and bounded client interactions require a disposable real-map
sandbox. Crosshair bounds cannot contain every placement, physics effect or
held interaction on a live server. Live sessions support read-only observations;
existing interrupted live scenes retain their recovery path.
Recovery interactions must match a saved cleanup entry, fixture bounds and
standing position. They permit only a short sneak hold or one sign punch;
the native client rechecks the exact sign and world before swinging. These
operations still use the live journal, snapshot and player-proximity guards.

```bash
toolkit mc capture doctor --target live --account XiguaJerred
toolkit mc capture site find --target <real-map-id> --account XiguaJerred --reason "Scout an unclaimed docs site"
toolkit mc capture run packages/the-storm/tools/captures/scenes/cooking.ts --site <site.json> --target <real-map-id> --reason "Capture cooking-pot instructions"
toolkit mc capture status <run-id>
toolkit mc capture render <run-id>
toolkit mc capture review <run-id>
toolkit mc capture export <run-id> --docs ts-mc-docs
```

`site find` uses the player's ordinary `/rtp`, verifies wilderness, retains a
schematic and four freshly rendered views, and returns a private site file.
Choose natural terrain with safe ground at the scene's staging point.
`site select` checks and scouts the player's current location instead of using
RTP. It applies the same wilderness check and retains the same evidence.

Stateful demonstrations can use a disposable copy of a real saved map:

```bash
toolkit mc sandbox up --profile storm-dev --provider docker --world real-map --map-directory /path/to/saved-map --map-spawn '[68.5,83,66.5]' --ttl 4h --json
```

Choose a verified safe spawn on that map. The local profile keeps the normal
spawn safety checks, creates an isolated database, omits synthetic fixture
plugins and outbound integrations, and reserves only the local spawn chunk.
The loopback connection forwards a TEST-NET address through Paper's PROXY
protocol, preserving the server's normal forwarded-address admission check.
Its connection belongs to this daemon session; recreate the disposable copy
after a daemon restart.
Production claims and parcel ownership are not transplanted onto unrelated
terrain. Import copies saved world content without player files or session
locks, records its fingerprint privately, and never writes to the source.
The source must use Paper's `dimensions/minecraft/overworld/region` layout.
Flat/void rehearsals remain private QA; published screenshots need real terrain.
The server must advertise the `capture` capability from the matching
TheStorm/MCBridge artifact. Doctor fails explicitly for missing tools, launch
prerequisites, server capability, or a disconnected/non-rendering client.

Each run holds a target/account lock and atomically journals its checkpoint
under `~/.toolkit/mc/captures/`. It refuses sites with existing block entities
or module-owned resources. Before introducing demo items it saves the original
inventory, game mode, vitals, effects, flight state, progression, and position.
Temporary progression and plugin resources register durable compensation
**before** mutation. Cleanup replays it in reverse, checks module state, moves
outside the footprint, restores and fingerprints the terrain, returns the
player, and restores inventory using a compare-and-swap check. A failed
compensation remains in the journal. Runs and logs are private and can contain
player data; do not upload them as PR assets.

```bash
toolkit mc capture stop <run-id>
toolkit mc capture recover <run-id> --target live --reason "Restore interrupted capture"
toolkit mc capture rehearse <scene.ts> --site <site.json> --target <production-profile-sandbox> --reason "Rehearse docs scene"
```

Stop requests release inputs and enter cleanup. Recovery uses saved
compensation and does not import or replay the original scene. Recover before
starting another capture against an unfinished site. Rehearsal copies the
retained site's terrain into an empty owned `storm-prod`/`storm-candidate`
sandbox and owns its `CapturePreview` client. It requires the matching server
capability and enabled gameplay/rollout prerequisites; published sandboxes'
closed Flags bootstrap does not prove flag-gated Stargate behavior. Rehearsal
assets are private QA and are refused by docs export. Published media must
come from completed live runs or fingerprinted real-map copies with verified
restoration.

Screenshots and short step sequences are the default. Use `context.record`
for motion that explains the behavior. Its generic recorder allows ordinary
HUD, menus, input, and world transitions without freezing the camera. It
records actual 1280×720 framebuffer samples at 30 fps, at most 60 seconds;
missed samples fail instead of duplicating frames. Schema 4 docs receipts and
their neutral contract remain separate from the RWF spectator receipts.
`context.step` records client-observed frame markers inside a clip. An
annotation's optional `atStep: "open-start"` resolves against
`context.step("open", ...)`; millisecond start/end values are offsets from
that marker. Missing markers, overlong actions, and out-of-range cues fail.

Edit the run's `*.presentation.json` to adjust normalized arrow/box/label
geometry and captions, then render again. Rendering keeps originals intact,
checks frame hashes, and validates both plain and annotated MP4 derivatives
with ffprobe. Review serves the actual docs component on loopback, including
timed overlays, seek buttons, an annotation toggle, and text fallback. Videos
use ordinary controls and never autoplay. The same SVG geometry produces
shareable annotated WebP/MP4 exports.

Export verifies provenance and derivative hashes, copies only allowlisted
public media, preserves replaced assets privately, and prints escaped markup
for player docs. It never publishes run journals, absolute paths, coordinates,
chat logs, tokens, or screenshots from rehearsal. The docs build validates
manifest identities, required derivatives, and all built media references.

For an existing menu or landmark, use a read-only observation instead of staging
a scene:

```bash
toolkit mc capture observe /private/presentation.json --target live --account XiguaJerred --reason "Capture the current player guide"
```

The file uses the same presentation schema as a scene capture. Observation takes
fresh frames after terrain sections finish loading and rendering, checks the client's UUID and world against the target
server, and uses the same account lock, private provenance, render, review, and
export steps. It leaves the current screen, inventory, progression, and terrain
alone and works with an older bridge that provides ordinary info and players
routes. Local observations require a fingerprinted real-map copy and an imported
dimension; a generated auxiliary world does not inherit that provenance.

Add `--seconds 3` to record a short view instead of a still (1–60 seconds).
The recorder uses the same verified native framebuffer receipts as scene clips
and restores its window settings. Observation does not trigger gameplay: drive
the demonstrated flow separately after the native recorder reaches `CAPTURING`.

Real-map sessions can explicitly use a reachable flag provider with
`--rollout-url <https-endpoint> --rollout-deployment <catalog>/<stage>`. This changes
only the disposable server's bootstrap and records that choice in its private
provenance. It reads the provider's actual decisions; it never opens a closed
gate or changes remote targeting. Credentials and query parameters are refused.
Without both options, the profile retains its inert local rollout reader.

Repeat `--capture-feature` to enable `stargates`, `quests`, `shards`, `arena`,
`rwf`, or `advancements`. Their required gameplay services load together;
external chat, bots, and AI modules stay omitted. RWF requires saved terrain
under `dimensions/minecraft/rwf`; Stargates requires the saved creative world
under `dimensions/minecraft/creative` for its destination service. Cross-world
server hubs are omitted from this isolated copy; player networks remain available.
Arena captures enable the Colosseum and omit unrelated survival arenas, which
have separate map readiness requirements. The Colosseum retains its main-world
configuration. The generated Multiverse
registry loads imported normal worlds before
The Storm validates them; plugin-owned creative and Skylands retain their own
loaders. Shards'
drop-world list is mapped to loaded worlds; its authored altar coordinates and
strict block validation remain intact. Use a map whose configured arenas,
altars, and NPC locations exist before enabling those features.

Scene recovery verifies its terrain, player body, and declared module state.
Starting camera positions must have clear body space before a checkpoint is
created. Ordinary movement uses guarded client input; presses that include use
or attack still require a bounded fixture target.
Progression state outside that contract belongs in prepared observations on a
disposable target, which is removed after the demonstration.

Scenes can register a `player-command` compensation with an expected reply and
an exact standing/aim point. Cleanup observes that reply before restoring the
target's terrain. Bank and shop signs still use native breaking to remove their
registered resources; a break compensation can request sneaking for admin shop
removal. Held-input failures release the controls, and aiming accounts for the
actual eye height after crouching.

Actors are Citizens NPCs, so Storm's `Humans.isHuman()` (no `NPC` metadata)
filters them out of most Storm listeners: towns, economy, shops, quests,
tracks, arena and similar flows ignore an actor exactly as they ignore story NPCs. `rwf` only excludes
its own `rwfbots` registry, so it counts harness actors as players. Test those
listener paths with a real client, not an actor.

## Playtests

A playtest file default-exports `defineScenario({...})` from
`@shepherdjerred/mc-harness/playtest/define.ts`: required profiles, plugins and
capabilities, actors, an optional region, `setup` and `run`. `run` receives
`command`, `we`, actor handles (actions throw when they do not take effect;
`attempt` returns instead), `step`, events, and `expect` (`block`, `command`,
`event`, `chat`, `log`, `inventory`, `that`).

`POST /playtests` loads each file in a child process, creates a sandbox from
the first scenario's profile unless a target is given, and runs each file in its
own child process, killed 90 s past its `timeoutMs`. Each run writes
`~/.toolkit/mc/runs/<runId>/`: `report.json` (steps, assertions, and on failure
every actor's observation plus event and log tails), `events.jsonl`,
`server.log`, and `region-before/after.schem`. Exit codes: 0 passed, 1 failed,
2 errored or timed out. Playtests run on sandboxes only.

## Builds

A build directory is the unit of work: `build.json` (name, world, anchor,
seed, captured site box and `siteHash`, canvas id), `build.oplog.json` (ordered
WorldEdit, paste and console ops, each with explicit coordinates and a
`source` of `manual` or `program:<sha>`), `build.ts`, `site/` and `renders/`.

- **Capture** snapshots the site box (bridge `.schem`) and analyzes it
  (heightmap, water/vegetation masks, `siteHash`). It stages the site, manifest,
  preview and capture journal boundary together, restoring the preceding capture
  if publication fails. Installing the boundary first invalidates old expected
  results even if the process exits during a recapture.
  New captures bind the site directory, manifest and journal with a shared UUID
  and a digest of every captured artifact. Every site reader rejects a missing,
  changed or interrupted capture, including a same-box, same-block recapture.
  Run capture explicitly again to repair it.
- **Canvas** is a void sandbox with the site pasted at its real coordinates;
  **run** resets it to the site, replays every op, and freezes the result as
  `expected.schem` + `expected.json`. Publication stages the JSON and all frozen
  schematic parts together and rolls them back if installation or journaling
  fails, preserving the preceding successful run and its program provenance.
  Each new run installs `expected.run.json` before replacing frozen bytes and
  records the same identity in its journal entry. Expected reads, rendering and
  promotion validate that identity and the complete file hashes, rejecting mixed
  generations after interruption. Rerun the build to replace an interrupted run.
  The snapshot and region read must cover identical blocks and block-entity
  positions/holder blocks before a run is published. Expected renders and
  promotion recheck both artifacts, including
  complete tile coverage, before accepting evidence or mutating a target.
  Region reads expose block-entity holders, not NBT types or contents; inventory
  and sign-text equality across the read and snapshot is outside that contract.
  The run identity still binds the complete frozen schematic bytes.
- **Compile** stages its schematic, program snapshot, checksum record, op log
  and compile journal entry under one publication lock. Failed staging or
  installation restores the preceding compile and journal. The op log installs
  last, after its referenced artifacts and journal entry.
- **Render** draws a contact sheet of the site, or of a region inside it
  (`render <dir> <x1,y1,z1> <x2,y2,z2>`, from any source) so map-scale builds can be
  reviewed one district at a time. `--source canvas|expected|compiled`
  picks where the blocks come from; `compiled` applies the op log's paste
  ops and the compiler's clear boxes to the captured site offline, so a DSL
  build's `compile → render → lint` loop needs no server. Compiled renders
  and candidate saves verify the captured schematic against `build.json`'s
  site hash before applying operations; recapture if the snapshot changed.
  Compiled renders
  reject unsupported WorldEdit or console ops, rotated pastes, and ops for
  another world before saving evidence; run the build and render its expected
  result or canvas instead. Offline lint still reports skipped operations.
  Looks beyond the default sheet: `--mode
  value|normal|squint|relief|light`, `--views sheet,elevations,hero,pov,
  survey`, `--grid n` coordinate lines, `--floor y` and `--section z` cuts
  (build-local, anchor-relative), `--crop front-door|centre|nw|…` close-ups,
  and `--compare <name>` (before, after, and a plan of changed columns
  against an earlier render of the same region, or of a region containing
  it, using the selected mode on all three panels). Every render keeps its grid as `renders/<name>.schem` and a sidecar
  `renders/<name>.json` (source, files, grid hash, the world box it covers,
  lint summary, critique scores once scored). The render's files and journal
  entry are staged together; failed publication
  restores the preceding evidence even when reusing a render name. Render inputs,
  program provenance and iteration stamping are read under the same publication
  lock; compilation and imports hold that lock while changing their artifacts
  and op log, keeping grids, sidecars and journal iterations consistent. When one program produced the
  render, its snapshot is kept too as `renders/<name>.build.ts` (the copy
  `compile` keeps beside its schematic): for `--source compiled` every op in
  the log must come from that one compile, for `expected` it is the program
  the last `run` ran, and for the canvas both must agree and that run must
  target the exact sandbox being rendered. A replacement canvas needs a new
  run before its renders can carry program provenance. A log with manual
  or imported ops has no single program, so those renders keep none.
  Run provenance belongs to the current capture. Recapturing clears the default
  canvas and blocks old expected snapshots until a new run completes; archived
  renders remain available. `run` validates its program snapshot before changing
  the sandbox or expected files.
  Each compile stores original SHA-256 checksums for its program, whole schematic,
  and paste tiles. Reusing its program verifies those artifacts before copying
  or reviewing the saved text. A changed or missing referenced compile snapshot
  is an error; it is never treated as
  a programless render or candidate. Missing textures fail before images or
  sidecars are written. Cropped light views retain the whole build's light
  field and crop origin, including lamps and openings outside the window.
  Explicit hero views trim empty headroom while keeping that lighting context.
  Rendering unit tests use an authored asset pack and the real renderer; full
  Mojang-asset acceptance runs separately from CI.
  Named close-ups and positional region boxes crop whole-site faces and shading;
  region sidecars still contain only the selected world box. Only deliberate floor/section
  cuts expose new surfaces. Implicit critique requires a render of the current
  capture, while named historical renders remain available. Expected render
  provenance validates the program of the frozen run independently of later
  compile artifacts.
  Positional renders also save hashed surroundings under `renders/context/`.
  Comparisons restore each panel's own context and validate it against its
  selected-region schematic. Older regional renders without context must be
  rendered again before comparison.
  Invalid sidecars also fail instead of selecting an
  older render, and critique verifies the saved schematic against its hash
  before scoring or updating the journal. Code-only critique also validates
  the reused record's render, iteration, grid, rubric and score against its journal entry.
  Rendering the same name again requires a fresh visual critique before code-only reuse.
  Saved critique evidence must contain exactly the rubric's axes, their summed
  total and maximum, and the first lowest axis in rubric order.
  Critique images carry the checksum of the bytes scored by the visual model;
  code-only reuse, grading and archival reject changed images.
  Every critique keeps its own schematic under `judge/grids/`; reuse, grading and
  archival verify its grid hash independently of the journal and record. Reusing
  a render name cannot replace that earlier evidence.
  A sidecar may reference only its own `renders/<name>.build.ts` program artifact.
  Run journals may reference only `schematics/program-<hex-digest>.build.ts`;
  program reads reject symlinks outside the build. Resume's latest render also
  belongs to the current capture, while its journal retains historical entries.
- **Journal.** Every command that changes or looks at the build appends a
  line to `journal.jsonl` (compile, run, render, lint, critique, candidate,
  accept/reject, promote, resume) with the iteration it belongs to (one per
  render). `note <dir> "<text>"` records an observation; `log <dir>
  [--tail n]` prints the journal; `resume <dir>` assembles what a fresh
  context needs — the brief, `notes.md` (shown as observations, not
  instructions), the journal verbatim, the live state and the clock — and
  deliberately sets no next steps.
- **Critique** (`critique <dir> [--render name] [--rubric micro|map]
  [--stage visual|code|both] [--model id]`) renders the judge sheet of a
  saved render, has a vision model score it blind 0–5 per rubric axis with
  up to five notes, then (with `build.ts`) a second call reviews the
  program against those scores and lint and returns up to five ranked
  changes starting from the lowest axis. The result is written as
  `judge/critique-<ts>-<hash>.{png,json}`, logged, and copied into the render's
  sidecar through a transaction. Completed critiques remain in a validated
  pending bundle until publication succeeds; retrying the same request reuses
  both visual and code results. If preparation metadata is missing, retry validates
  the content-addressed verdict, sheet, grid and rubric before rebuilding it.
  Preparation markers publish by atomic rename. Incomplete, ambiguous or corrupt
  pending evidence fails before model calls.
  Critique snapshots its inputs under the publication lock and revalidates the
  render identity and schematic before publishing. Replacing the same render name
  during model calls rejects the stale critique, preserves the newer render and
  retains the completed pending result; critique the current render again.
  Without a model credential, `--scores "axis=n,…,aesthetic=n"
  [--note "…"]` records scores given by eye under the model name `by-eye`
  (visual stage only), so the journal still shows the critique.
- **Candidates** (`candidate <dir> save --name n [--force] | ls | show n |
  pick n | knockout [--among a,b] [--rubric] [--model]`) keep versions of
  the program and op log, compiled offline, under `candidates/<n>/` (a log
  with ops the offline compiler cannot apply, such as WorldEdit commands
  other than `//set air`, cannot be saved: the candidate would not be the
  build).
  `knockout` is a keep-best tournament: the incumbent (`build.json`
  `best`) meets each challenger on anonymised judge sheets, order-swapped;
  a tie keeps the incumbent. Every participant's restore files and offline
  replay are validated before rendering or model calls. Critique evidence is validated
  before rendering or model calls; accepted and rejected scores use that same
  validated snapshot. Participant metadata, scores and judge sheets are captured
  under the publication lock. Each checkpoint and winner publication revalidates
  those exact candidate versions under the lock; a force-save during judging
  rejects the stale result before publishing best or outcomes. Every bout is written under `judge/` and
  logged as an accept and a reject, and the winner becomes `best` after each
  completed bout, even if a later model call fails. Each tournament attempt
  checkpoints its identity before judging and persists the validated verdict
  before publishing the paired outcomes and checkpoint together. Failed
  publication rolls both files back; retry reuses that verdict without another
  model call and deduplicates outcomes if a process exit left a lagging checkpoint.
  One process-wide tournament lock spans snapshotting, judging and publication,
  so a second invocation fails before it can make duplicate model calls.
  A damaged saved verdict fails before judging. The pair record
  records both candidate grid hashes. Each scored outcome references its exact
  grid and critique record; grading revalidates those references and totals.
  `pick`
  validates the saved grid, op log and program before staging the working
  version, including replaying referenced schematics and matching the saved
  grid hash. Saved programs carry their own checksum, so removing a compile
  snapshot does not prevent restoration and changed program bytes fail.
  Failed staging or installation restores both prior working files;
  candidate picks stage their journal entry with those files, so malformed or
  unwritable journals cannot leave an unrecorded selection active.
  If rollback itself fails, the error identifies retained recovery files.
  Retrying an interrupted tournament with the same pool, candidate versions,
  rubric and model resumes its remaining challengers without rejudging earlier
  bouts. Changing those inputs starts a new tournament. The default iteration
  loop challenges only grids not already eliminated
  by the same model, rubric and judging policy, regardless of candidate names.
  Default pools contain one name per grid hash and prefer the incumbent's name.
  Explicit comparisons of identical grids cannot eliminate their shared hash. Replacing a loser's grid makes
  it eligible again; `--among` requests explicit rematches.
  Saving candidates outside an explicit `--among` pool does not reset its checkpoint; the
  original incumbent remains part of its fingerprint even after defeat.
  Legacy scored outcomes without critique identity and critique records without
  image checksums, render iterations or saved grid schematics cannot prove their scores; start a new capture and critique
  before using them as graded evidence. Unbound legacy tournament decisions
  require an explicit `--among` rematch.
  Incomplete candidate directories and metadata names that disagree with their
  directory fail listing, resume and judging.
  Saving also rejects existing candidate directories with missing or invalid metadata,
  including with `--force`, and preserves their remaining artifacts.
  Saves read all working evidence under the publication lock and serialize the
  same op-log snapshot used for the candidate's grid, program and metadata.
  Saves stage every artifact and the save journal entry before publication;
  failed staging or installation preserves the preceding candidate and journal.
  The journal publishes first so an installed candidate already has its save entry.
  Publication holds a workspace-wide SQLite exclusive lock across staging,
  installation and rollback. Direct journal appends use the same lock, and bout
  publication reads and stamps its outcomes while holding it. Run journals are
  staged with the frozen artifacts. A competing publisher fails before changing any
  files; the operating system releases the lock when its process exits. A small
  transaction record lets the next publisher restore the prior files after a
  process exits mid-install, or finish cleanup after a completed install.
  Run holds that lock from reading its op log and program through resetting,
  replaying, snapshotting and publishing, so a recorded edit cannot slip into a
  frozen result attributed to an earlier program. Canvas creation also holds it.
  Toolkit's recorded canvas commands use the standalone protocol lock from
  before the server write through op-log recording, so a render cannot attribute
  an intervening manual edit to a program. The thin client imports no build or daemon implementation.
  The persistent `.publication-lock.sqlite` file must stay in place, including
  while idle, so every publisher locks the same inode.
  `.knockout-lock.sqlite` likewise stays in place while a tournament is active
  and serializes the full model-call sequence independently of short publishes.
  Candidates record the captured site's hash, world and bounds; picking or
  judging one against another capture fails. Recapturing clears the incumbent
  and preserves old candidates for inspection. The default tournament selects
  only candidates for the current capture; explicitly naming an old candidate
  still fails. Pair records reference archived, content-addressed judge
  images, so replacing a candidate never changes earlier judgment evidence.
  Eval archival permits cross-build judge inputs only inside the declared
  task root (including its `repo` and `out` directories), resolves symlinks
  before reads, and defaults subsequent archive
  copies to their own source directory.
  Standalone pair and absolute records carry the SHA-256 of every image sent
  to the model, as tournament and critique records do. Every archive copy
  verifies these bytes; records without checksums cannot serve as evidence.
  Invalid current or historical judge evidence fails grading with a reason
  and is never published as a partial benchmark archive.
  Each capture also marks the append-only journal; trajectory grading counts
  only renders, critiques and decisions after the latest capture.
- **Scratch** (`scratch <dir> [--size n]`) makes `<dir>/scratch/`, an
  ordinary build directory beside the site (flat grass over dirt up to the
  anchor, air above) for trying a wall, a roof or a tree with the offline
  loop before it goes in the real program.
- **Import** turns a `.litematic`, `.schem` or OBJ mesh into a schematic
  under `schematics/`, appends a paste op (`source` `import:<sha>`), lints it
  and renders a preview.
- **Replay** proves the log is deterministic on a fresh seeded sandbox. Random
  WorldEdit `%` patterns are not, so promote never depends on replaying ops.
- **Promote** checks the target still matches `siteHash`, requires the dry
  run's `planHash`, snapshots the box for undo, pastes `expected.schem`, and
  verifies it cell by cell. The journal (`~/.toolkit/mc/journal/<target>/`)
  records the snapshot id; **undo** restores it last-in-first-out.
- **Library** (`library ls|search|show|use`) browses mc-build's curated
  programs; `use` copies one over an untouched scaffold `build.ts` (an edited
  one needs `--force`).
- **Components** (`component ls|search|show|render|propose`) browse the shared
  helpers programs import and harvest new ones: `propose <dir> <file> --name
  n --description d` copies a self-contained build helper into
  `packages/mc-build/components/<name>/`, writes `meta.json`, derives a demo
  from the build program, renders `demo.png` and prints the review checklist
  (it refuses to overwrite).
- **Judge** (`judge <a> <b> [--rubric micro|map] [--model id]`) asks a vision
  model which of two judge sheets is the better build, once in each order;
  when the orderings disagree the verdict is a tie, and no scores come back
  from a comparison. `judge --absolute <a> [--rubric micro|map]` scores one
  sheet 0–5 per rubric axis (functional axes first, the overall aesthetic
  question last and separately, so it cannot halo the rest). Both default to
  `gpt-6.1-sol` and call it through `llm-gateway` as caller `mc-harness`:
  `toolkit mc build judge`, `critique` and `candidate … knockout` supply the
  developer virtual key (`LLM_GATEWAY_URL`, `LLM_GATEWAY_API_KEY`,
  `LLM_GATEWAY_HOST`) themselves, and a direct `bun` run (evals, bench) goes
  through `toolkit run --env LLM_GATEWAY_URL,LLM_GATEWAY_API_KEY,LLM_GATEWAY_HOST --`.
  A PNG argument is taken as a
  judge sheet (`scripts/render.ts --judge-sheet`); a build directory is
  judged by a judge sheet of the rubric rendered from its frozen canvas
  result (`expected.json`, from `build run`) and kept under `<dir>/judge/`,
  where the verdict is written too. Standalone PNGs compared with a build
  directory are copied there by content hash before judging, so changing or
  deleting the original cannot alter the recorded evidence. The build graders
  record the library comparison in the eval report; looks are rated by the
  bench (`evals/README.md`), never by pass/fail.

The CLI reaches servers only through the daemon socket, so the daemon remains
the sole owner of sandboxes and bridge tokens.

## Live minecraft-tsmc

`--target live` (never inferred) makes the daemon's `LiveService`
(`src/live/`) the target. It reads cluster state as the
`mc-sandbox:mc-harness` ServiceAccount (`kubectl --as`, or its own kubeconfig in
direct mode): the StatefulSet, pod `minecraft-tsmc-0`. An offline server is a
409 refusal. The harness never
scales, patches or annotates anything. When usable, it supervises a `kubectl port-forward` to the
pod's MCBridge port 25580. The bridge token comes only from the daemon's
`MC_BRIDGE_TOKEN` environment (from the `storm-brain` 1Password item). Logs come
from bridge `log` events, because the ServiceAccount has no `pods/log` there.

Every write route goes through `guarded()` (`src/daemon/live-routes.ts`).
Sandbox writes run directly. Live writes are assessed and authorized by the
pure guard (`src/live/guard.ts`) from the `x-mc-*` request headers (reason,
allow-players, allow-protected, confirm-dangerous, affects):

- **Tier 0**: commands and actor moves, journaled only.
- **Tier 1**: WorldEdit, paste, snapshot restore and actor block actions. The
  write's box is snapshotted on the bridge before it runs, so
  `live undo` can restore it.
- **Tier 2**: regions over `mcLiveMaxRegionVolume` and dangerous commands.
  Dangerous commands need `--confirm-dangerous`. Scheduled Velero backups
  cover the volume; the harness does not take one.

The guard refuses outright:

- console block commands, which could not be undone;
- worlds outside `mcLiveWorlds`;
- boxes over the snapshot limit, and selection-less WorldEdit shapes without
  `--affects`;
- humans inside the box. Humans within `mcLiveNearPlayerRadius` need
  `--allow-players`; NPCs are ignored;
- boxes intersecting `mcLiveProtectedRegions` (by default the Zombies
  settlement in `world`, x 1712-1871, z 2128-2287) without `--allow-protected`.

Each attempt that passes the guard is appended to
`~/.toolkit/mc/journal/live/<date>.jsonl` with its reason, tier, box, humans
online and snapshot id, whether or not it succeeds. `live undo` is
last-in-first-out over overlapping boxes.

Live needs neither Docker nor a checkout. The daemon preflights Docker only when
a sandbox is requested. `TOOLKIT_MC_RUNTIME_ROOT` names a deployed runtime, which
is the `bun run build` bundle of the daemon stored at its repository path. With it set,
toolkit never looks for a checkout and refuses sandbox, client, playtest, build
and capture commands. Iris's `deploy:jobs` installs one on `jobs`.

Operator steps: the wiki how-to "Operate The Storm with the agent harness".

## Plugin data

`toolkit mc files` pulls files off a sandbox or live tsmc without touching the
server: `ls` and `get` for any allowlisted path, and `rwf ls|get` for rwf match
recordings (`plugins/TheStorm/rwf-recordings/yyyy/MM/dd/<matchId>.rwfrec.gz`)
and rwfbots decision traces (`plugins/TheStorm/rwfbots-traces/<matchId>.gz`),
with `--gunzip` to decompress while saving.

- Paths are relative to `/data` and confined to `plugins/TheStorm/**`,
  `logs/**` and region folders: `<world>/dimensions/<ns>/<dim>/region/**`
  (Minecraft 26.x, e.g. `world/dimensions/minecraft/overworld/region`) and the
  legacy `<world>/region/**`. Absolute paths and `..` are rejected; the daemon
  also resolves the path inside the server and refuses a symlink that leads
  elsewhere.
- Only `test`, `realpath`, `find` and `cat` run in the server, through
  `docker exec` or `kubectl exec` as the scoped mc-harness ServiceAccount
  (`pods/exec` on the sandbox pod or `minecraft-tsmc-0`, container
  `minecraft-tsmc`). Live reads need a running pod but no bridge token. An
  offline or unready server is refused.
- The daemon writes the file itself (absolute `--out`, never overwritten
  without `--force`) and returns its size and sha256.

## Commands

```bash
bun run typecheck
bun run test
bun run lint
bun run daemon     # run the daemon in the foreground (toolkit mc daemon start detaches it)
bun run evals -- --agent codex --tasks e1,e4   # agent evals (Docker + model spend; see evals/README.md)
```
