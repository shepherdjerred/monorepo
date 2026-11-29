# Arcade

One Discord application hosts game sessions through a dedicated streaming-account
pool. Games share authentication, voice admission, account leases, media transport,
and persistence. Each game owns its runtime adapter and browser presentation.

| Game            | Runtime                      | Controls                          | Statistics                                            |
| --------------- | ---------------------------- | --------------------------------- | ----------------------------------------------------- |
| Mario Kart 64   | SpaghettiKart native decomp  | Four N64 ports                    | Race history, placements, course records              |
| Pokémon Emerald | Existing decomp WASM runtime | Shared commands and bounded goals | Party, progress, milestones                           |
| Mario Kart Wii  | WebCompiled WASM/WebGPU      | Four GameCube ports               | Race history, placements, vehicles, course records    |
| Smash Melee     | OpenSmash decomp WASM/WebGPU | Four GameCube ports               | Match history, placements, KOs, falls, self-destructs |
| Smash Brawl     | Patched headless Dolphin/EGL | Four GameCube ports               | Match history, placements, KOs, falls, self-destructs |

The server owns controller seats. A seat belongs to a signed-in browser socket
in the session's voice channel; leaving voice or disconnecting clears its input.
Players receive a separate browser feed. Spectators watch Discord Go-Live.
Public room pages and statistics remain readable after a session stops.

Open **Control settings** in the room to remap keyboard, mouse, or a connected
gamepad. Profiles are stored per game in the current browser. A nonstandard
controller starts with an empty map so its individual axes and buttons can be
captured. Mouse bindings apply over the in-room video. Emerald submits a shared
tap each time a mapped input is pressed.

The Melee and Brawl rooms show specials, recovery, and practice sequences for
the fighter on the player's controller port. The roster picker also works
between matches. Rebuild private Melee WASM assets with the current
`runtimes/prepare-assets.py` to expose live fighter forms to the guide. Older
assets still allow manual guide selection.

There is one save writer per server and game, one session per voice channel,
and at most two sessions overall. Wii, Melee, and Brawl share one heavy-session
slot. A new session snapshots the game's save entries before starting.
Only the starter or a server moderator can stop a session.

Results freeze Discord attribution at the start of a race or match. Completed
results are deduplicated by round ID; CPU players, aborted rounds, team fights,
and kart battles do not enter detailed standings. Unobserved values are nullable.
Brawl reads the game's countdown and signed self-destruct penalty. Timed scores
combine KOs, deaths, and that penalty; untimed clocks and other-rule scores remain
unavailable. Scene-loading transitions preserve a round until its result screen.

## Package APIs

`GameServerModule` in `packages/backend/src/games/module.ts` defines runtime,
input, save, screenshot, and telemetry behavior. `GameClientModule` in
`packages/frontend/src/games/module.ts` defines the game's browser panels.
The common package owns catalog, input, telemetry, statistics, and wire schemas.
Add a game to the server registry and client registry together. A client module
owns its complete `Room` component and scoped game styles. Shared room state and
actions live in `useGameRoom`; video, controls, account access and records are
portable components a game arranges in its own layout. MK64 and Emerald retain
their racing and pixel adventure designs; Wii, Melee and Brawl use separate
console-era presentations. Sharing transport does not require sharing a page.

Native producers send bounded RGBA, stereo PCM, and validated telemetry over
the private ARCD bridge. `runtimes/wire.json` generates the TypeScript and C++
definitions. WASM runs in owned headless Chromium profiles; Dolphin renders
through surfaceless EGL. Neither requires a desktop or display server.
Shutdown flushes game state and waits for media teardown before returning the
streaming account to the pool.

## Contributor commands

Run from the repository root:

```sh
bun install --frozen-lockfile
bunx turbo run generate
bunx turbo run build typecheck test lint --filter='@arcade/*' --filter=@shepherdjerred/arcade
docker buildx bake arcade --set '*.platform=linux/amd64'
```

`config.example.toml` describes non-secret typed configuration; `ARCADE_CONFIG_PATH`
selects that file. Dedicated Arcade bootstrap credentials are `DISCORD_BOT_TOKEN`,
`DISCORD_APPLICATION_ID`, `DISCORD_CLIENT_SECRET`, and `DISCORD_STREAMING_TOKENS`
(a nonempty JSON array of distinct streaming-account tokens). IDs and guild
membership are discovered at login, and duplicate account identities fail startup.
The command bot must match the configured OAuth application. No legacy bot
credential files are read. Streambot owns its separate account pool. Runtime
settings, session limits, and goal grants remain independent of pool size.
Rollout and account ownership default off.

Emerald goals use `CODEX_AUTH_JSON_B64`, the complete ChatGPT subscription auth
cache from the dedicated vault item. Startup validates it and seeds a private
`CODEX_HOME` on a dedicated backup-excluded credential volume. Refreshed credentials survive pod restarts;
changing the vault seed replaces that cache. Credentials stay outside game saves
and archives. A bare OAuth access token does not replace the CLI's subscription
authentication cache.
The existing Pokémon Codex adapter owns credential validation and cache persistence;
Arcade wires its bootstrap environment without another provider credential reader.
Local goal-enabled processes must set `CODEX_HOME` to an absolute private directory.
The native goal runtime disables shell, browser, and local-image tools and denies
file-tool reads of the credential home and process filesystem. Its only game
execution interface is the `pokemonctl` MCP adapter: it invokes a fixed CLI with
literal argument words and forwards only the per-goal control credentials.
Screenshots are attached by that adapter from its validated output directory.
Native filesystem tools fail closed on hosts without the required sandbox;
semantic game controls do not require Linux user namespaces.

Private WASM builds use `runtimes/prepare-assets.py --help`. The script accepts
a dedicated clean checkout of the pinned upstream, an Emscripten SDK, and an
operator-owned dump. Melee uses NTSC-U 1.02; Wii uses clean PAL RMCP01 because
that upstream translator targets PAL addresses. Brawl requires RSBE01 revision 2.
Build outputs and disc dumps stay outside Git and container images.

Assets live under `runtimeAssets/{mk64,emerald,mkwii,melee,brawl}`. MK64 expects
`rom.z64`, Emerald expects `pokeemerald.wasm`, and newer games require the
preparation script's checksum manifest. Saves live under
`stateRoot/<game>/<guild>`. The database is separate from saves.

The homelab chart runs one controller. The retired MK64 and Emerald controllers
are absent; their original storage claims remain for recovery. The
existing edge serves `https://arcade.sjer.red` as the canonical origin for Discord
links, sign-in, and browser controllers. Mario Kart aliases redirect there while
preserving paths and queries; old Pokébot addresses redirect to its root.
The preserved Discord application uses the Arcade OAuth callback and keeps the
old callbacks for rollback. Users sign in again after changing origins.
The `arcade/prod` Flags deployment controls session and game rollout.
Account handover and rollback use the wiki's Arcade migration guide. Source tests
do not replace real-game controller, audio/video, latency, and concurrent-session acceptance.

ROM-gated media acceptance can run without Discord accounts:

```sh
bun packages/arcade/packages/backend/src/runtime/probe.ts --game melee --assets /private/arcade/assets --output /private/arcade/probe --seconds 30
```

The probe writes a screenshot and a JSON report with the longest capture gap,
gaps over 50 ms, busy readbacks, and video dropped for bridge backlog. It
exercises the raw runtime bridge. Compare it with the Discord Plays dashboard,
which shows Arcade's captured and repeated frames, browser decoder resets, and
encoder pressure. Full broadcast, statistics, and controller acceptance require
the active Arcade application and its configured Flags deployment.

Arcade records Mario Kart Wii, Melee, and Brawl to its private recording volume
when `arcade_recordings_enabled` resolves true and `recordingsRoot` is set. Each
encoder run captures the existing gameplay video and game audio before Discord
transport. See [How to retrieve an Arcade gameplay recording](../docs/wiki/src/content/docs/how-to/retrieve-an-arcade-gameplay-recording.md).
