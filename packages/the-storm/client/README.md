# Minecraft preview client

This developer tool controls a rendered Minecraft 26.3 client. The Fabric mod has its own Gradle build and is
never included in TheStorm.jar. The Bun launcher reuses The Storm's pinned
server harness, creates a separate client game directory, and keeps the
control sockets in a private temporary directory.

Run commands from `packages/the-storm`. Java 25, the repository's Gradle and Bun
pins, Docker, and an available graphical desktop are required. The dedicated
development client uses the offline name `StormPreview` (Gradle property
`previewUsername` overrides it); no launcher account or normal Prism instance is
read or changed. The mc-harness daemon also runs this client against its
sandboxes as `toolkit mc client` (see `packages/mc-harness/README.md`).

The harness can also launch a separate managed Prism instance with Prism's
signed-in account for an explicitly requested live session. Live actions are
restricted and pass through the harness's production safeguards; see the
mc-harness README for the commands and interaction limits. The standalone
preview commands below remain restricted to disposable local servers.

## Search and Destroy controls

The Fabric mod also records controls in an ordinary launcher without a preview
session. The server must negotiate the input channel and send recent match
observations before the client sends controls. Opening a screen stops control
samples, and disconnecting or changing the play connection clears pending
clicks and waits for a fresh observation. The preview bridge and its automation
remain disabled unless the launcher supplies a session. Scripted preview inputs
carry automated provenance and are not human demonstrations.

## Start a preview

```sh
bun run client preview
bun run client preview --world '/path/to/local/world'
```

The default profile prepares the full gameplay fixtures. `--world` copies the
source world into the disposable server; it never writes back to the source.
Use `--vanilla` for a minimal server with gameplay modules disabled.

The launcher prints the path to `session.json` when the player joins. In a
second terminal, pass that path with `--session`. The session's socket
addresses are valid only while the preview is running. Ctrl-C or the `stop`
command closes this session's client and server. Screenshots, command
transcripts, and logs remain under `.cache/client/<session>/`.

## Connect to live The Storm

On macOS, `bun run client live` delegates to
`toolkit mc client start --target live --account XiguaJerred --reason ...`.
The harness builds the mod, owns the temporary Prism instance, and journals
live actions. It requires the existing `26.3` Prism instance and signed-in
account. The session file printed on connection routes actions through the
harness; live world interactions require a bounded capture scene. `viewpoint`,
`tour`, `smoke`, and fixture controls are sandbox-only. Client actions and
commands affect the live server; use them only for authorized work. Captures
and command transcripts remain under `~/.toolkit/mc/clients/` and can contain player
information. The server may need to be awake before connecting.

## Inspect and control

```sh
bun run client status --session <session.json>
bun run client viewpoint --session <session.json> --args '{"name":"market"}'
bun run client capture --session <session.json> --args '{"name":"market"}'
bun run client look --session <session.json> --args '{"yaw":180,"pitch":20}'
bun run client input --session <session.json> --args '{"buttons":["forward","jump"],"ticks":20}'
bun run client hotbar --session <session.json> --args '{"slot":0}'
bun run client use --session <session.json>
bun run client attack --session <session.json>
bun run client inventory --session <session.json> --args '{"open":true}'
bun run client close --session <session.json>
bun run client respawn --session <session.json>
bun run client sign-write --session <session.json> --args '{"lines":["[Shelf]","cobblestone","",""]}'
bun run client release --session <session.json>
bun run client command --session <session.json> --args '{"text":"arena join settlement"}'
bun run client stop --session <session.json>
```

`status` reports position, orientation, health, hunger, inventory item names and
components, the targeted block or entity, and the current screen and container.
`use` and `attack` operate on the crosshair target through ordinary game APIs.
Commands omit the leading slash and run as the preview player on its local
server.

`bun run client server-list --session <session.json>` disconnects the owned
preview client and opens its multiplayer list with The Storm's local address.
Use `capture` there to verify the server icon and MOTD; screenshots also work
outside a world. This changes only the disposable client's server list.

Input buttons are `forward`, `back`, `left`, `right`, `jump`, `sneak`, `sprint`,
`attack`, and `use`. A request holds them for 1–100 client ticks, then releases
them. Closing its controller connection, opening a screen, dying, or issuing
`release` cancels the input. An overlapping input request is rejected. Hotbar
slots use indices 0–8.

To click a container, first inspect its `containerId`, `stateId`, and `slots`:

```sh
bun run client click --session <session.json> --args '{"containerId":1,"stateId":0,"slot":0,"button":0,"mode":"quick_move"}'
bun run client inventory --session <session.json> --args '{"open":false}'
```

Replace the example IDs with those from the current status. A stale container
or state is rejected. Modes are `pickup` and `quick_move`; mouse buttons are
0 (left) and 1 (right). Screenshot names contain letters, numbers, underscores,
or hyphens, and the completed response gives the PNG path.

`close` dismisses the current screen through its ordinary close action, including
the first-arrival dialog. `respawn` presses the ordinary respawn action when the
death screen is open. `sign-write` types four lines into an open sign editor and
submits it; use a freshly placed blank sign, and check the result because the
game may reject text that does not fit. Named viewpoints live in `tools/client/viewpoints.json`. `tour` captures the
lobby, market, mystery box, and foundry. This tool supplies scripted inputs and
inspection; it does not implement autonomous navigation or a full-match player.

## Record rendered footage

For documentation of ordinary gameplay and menus, use `toolkit mc capture`
and its scenes, recovery, annotations, review, and export workflow documented
in `packages/mc-harness/README.md`. The generic native actions are
`record-arm`, `record-start`, `record-marker`, `record-status`, and
`record-cancel`. They retain the actual HUD, screen, world, and camera and
produce schema 4 `mc-docs-frames` receipts. Cancellation and missed sampling
slots produce incomplete receipts that cannot be exported. `release-inputs`
releases held keys without cancelling the recording; `release` cancels both.
`screen-inspect`, `screen-activate`, and cursor-based `messages` expose UI readiness.
`screen-type` edits an observed text field using its current revision and control
ID. `chat-open` expands real command output, `advancements` opens the vanilla
advancement screen (optionally selecting an installed root with `tab`), and `hover-slot` positions the pointer over an observed
container slot to render its ordinary tooltip. Hovering requires the current
container ID and state ID and never transfers an item. Local capture scenes
can cycle paintings only when the entire observed entity fits their declared
fixture; live entity interactions remain refused.
The spectator workflow below retains its independent RWF contract.

Place a spectator observer at the desired viewpoint in the owned sandbox's
visible windowed preview, close
all screens, and release scripted inputs. Arm the camera before starting the
event to be recorded:

```sh
bun run client video-arm --session <session.json> --args '{"name":"duel-red","frames":900,"fov":70}'
bun run client video-status --session <session.json>
bun run client video-start --session <session.json>
bun run client video-status --session <session.json>
```

Wait for `READY` before `video-start`, then for `COMPLETE` before encoding. The
camera stays at the observer's current position and orientation. Capture hides
the HUD, entity nameplates and below-name scores, and restores the previous HUD,
FOV, view bobbing, camera settings and window size when it finishes. The owned
window is sized using its measured pixel scale so high-DPI displays also render
exactly 1280×720 pixels. Ordinary clients without
a preview session leave these render hooks inactive. Camera control requests
are rejected while a capture owns the observer; `video-cancel` or `release`
cancels it.

The recorder samples actual 1280×720 framebuffer images at 30 fps. A 900-frame
run yields a 30-second clip; the limit is 1800 frames. It fails if a live sampling
slot is missed, the bounded image writer overloads, the camera or world changes,
or a screen or HUD becomes visible. Each original PNG has an index, monotonic
sampling time, observed camera, world tick and SHA-256 in `frames.json`. Names
must be unique: the frame directory and receipt use exclusive creation, and a
cancelled or failed recording remains explicitly incomplete.

```sh
bun run client video-encode --args '{"receipt":"/absolute/path/to/duel-red/frames.json"}'
```

Encoding requires `ffmpeg` and `ffprobe`. It validates every original frame and
sampling slot, checks all hashes before and after encoding, and verifies the
video's dimensions, rate, frame count, duration and lack of audio. It retains
the PNGs and writes `clip.mp4`, an exclusive encoding claim, and a `video.json`
receipt binding the video to the original frame receipt. These are unaccepted
capture artifacts. Binding the first 600 live duel ticks, retaining an early
terminal frame, and assembling the full pilot review schedule belong to the
preference collector.

The language-neutral capture inventory is `src/main/resources/storm-video.json`;
Java record checks and Bun boundary validation enforce it.

## Verify the helper

The pinned Loom build merges the verified Minecraft inputs into a local dependency.
The final archive processor sorts its entries, fixes timestamps, removes ZIP
extras and comments, and stores entries without compression so that macOS and Linux produce
the same checksum. Locks and strict verification metadata include that generated
dependency alongside the upstream artifacts.

Loom 1.17.21's public `addJarProcessor` compatibility hook is deliberately used
because it runs after the built-in processors; the newer processor hook runs
before built-ins that rewrite archive metadata. Check this ordering and API when
upgrading Loom, and change the processor ID when changing the archive recipe.
Refresh the generated dependency lock and checksum only after fresh builds on
both platforms produce identical archives with unchanged file contents.

```sh
bun run check:client
bun run test:client
bun run test:client-native
bun run client preview --vanilla --verify
```

For Red Warfare menus and flying candidate visits, use
`bun run client preview --rwf-experience`. This disposable profile stages
Training Yard, Copperworks and Tidewatch, enables the existing FakeBrain test
flags, and opens the preview player's kit and killstreak menus. It uses the
production 90-second voting opportunity, 20-second preparation interval,
30-second selected-map preview and five-second freeze, capped at eight
combatants. It does not change production flags or owned server content.
The profile is separate from `--vanilla`, `--rwf-duel` and `--rwf-map`.
After connecting, use `/rwf join`; the map menu is in hotbar slot 6 and host
settings in slot 7. `/rwf maps`, `/rwf visit <id>` and `/rwf return` drive the
same candidate flow. Set `/gamemode survival` before joining when checking
restoration to Survival, since the preview initially grants Creative.

The first two commands run Java quality checks and Java/Bun unit tests.
`test:client-native` uses Fabric's real-client framework to inspect a loaded
world, capture its inventory screen, record an actual frame, and verify
capture cancellation, HUD restoration and rejection of missed sampling slots.
GameTest renders once per 20 Hz tick; the full 900-frame, 30 fps recording check
runs in the ordinary client through `preview --vanilla --verify`, which checks
movement, input cancellation, hotbar selection, barrel interaction, item transfer, stale clicks, melee attacks, and
screenshots and an encoded 30-second recording through the actual socket bridge,
then closes the preview.
`preview --verify` also captures the four Settlement viewpoints.

The wire contract is versioned newline-delimited JSON. Requests contain
`version`, `id`, `action`, and `arguments`; responses repeat the version and ID
with either `ok: true, result` or `ok: false, error`. Java and Bun validate the
shared `protocol-fixtures.json`. Socket I/O runs outside the client tick; game
actions execute on the client thread. The bridge accepts at most 32 pending
requests and 64 KiB per request. Without the launcher's session bootstrap, the
bridge and preview controls stay inactive; match control recording remains available.
