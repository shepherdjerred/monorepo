# The Storm plugin constraints

Java 25 Paper plugin built with Gradle from `plugin/`. See README.md for the
layout, layering table and commands.

- One plugin, many modules. New gameplay goes in `plugin/modules/<name>/`, never
  in `dist` or `core`. `core` holds only what several modules share.
- Keep `domain` packages pure (JDK, `core.result`, and the module's own
  `domain`/`app` value types). ArchUnit fails the build
  otherwise; do not weaken or narrow those rules to pass.
- Never block the main thread: no JDBC, jOOQ, file or network I/O in
  `adapter.paper`, and never `join()`/`get()` a database future there. Complete
  futures back onto the main thread with `Scheduler.mainThread()`.
- Take time and randomness from `ModuleContext` (`InstantSource`,
  `RandomGenerator`); no `System.currentTimeMillis`, `Instant.now()` or
  `new Random()` in modules.
- Parse config, content and player input once, at the adapter, into records
  with `StrictYaml`. No defaults or fallbacks for missing or unknown values.
- Keep human-visible Minecraft and Discord copy in each module's
  `src/main/resources/copy/<module>.yml`. `GenerateCopy` compiles it into
  `domain.<Module>Copy`; use `core.text.MiniCopy` for MiniMessage templates.
  Inspect all catalogs with `bun run --cwd packages/the-storm copy:export`.
- The plugin never writes files the repository owns (config and content YAML).
- Pull-request CI runs unit tests only. The explicit `test:smoke` selection
  runs nightly on main (`paper-smoke-nightly`). Keep the smoke selection to
  quick startup, plugin loading and client interactions. `test:e2e` and
  `test:full` also run nightly as a report-only trial: read their results in
  Test Engine, and do not treat a green night as proof they passed. Startup,
  restart, load and native-client acceptance belongs to the committer outside
  CI. Run one only for the reasons in the root `AGENTS.md`, and record
  the result (see README.md). Paper suites stay in `excludedSuites`, outside both test
  tiers of the repository-wide rule in the root `AGENTS.md`.
- Tag tests that play whole matches or long scenarios `@Tag("simulation")`.
  PR `test` excludes the tag; `:sndbots:simulationTest` and
  `:war:simulationTest` run in the `extended` tier (`test:extended:jvm`,
  nightly on `main`).
- Keep test assertions intact; MockBukkit gaps are fixed by moving logic into
  the pure domain or covered by committer-run real-server integration tests.
- No `@SuppressWarnings`, `NOPMD` or `CHECKSTYLE:OFF`; the repository
  suppression check rejects them. Fix the finding instead.
- Change dependencies only in `plugin/gradle/libs.versions.toml`, then refresh
  locks and verification metadata (README.md).
- Copying from GPL/LGPL plugins is allowed with the upstream header kept.
  Citizens (OSL-3.0) is a runtime plugin and compile-only API dependency for
  story NPC bodies and rwfbots bodies, used only from
  their Paper/Citizens adapters; never copy or adapt its source.
  libraryaddict/RedWarfare is ported under the
  licence recorded in `NOTICE`, with an attribution header on each ported
  file. Towny and other unlicensed code are clean-room only.

- Gameplay that a player triggers through world interaction can be proven with
  `toolkit mc playtest run playtests/` (Citizens actors on the `storm-dev`
  sandbox; see the repository `minecraft-harness` skill). Client-only flows stay in
  `tests/e2e`.
- Seasonal and event Spawn transforms belong in reversible `SeasonalWorldOverlay`
  specs (`server/owned/plugins/TheStorm/overlays/*.json.gz`), never untracked
  live WorldEdit mutations. Cover the entire built Spawn + Colosseum footprint
  plus a ~50-block buffer computed from true built-column distance (never a hard
  rectangle) and feather the outer edge organically over ~40–50 blocks. Use
  `blocksOnly: true` on block-protected exclusions (`winter-vigil-fountain`,
  `parcel:shop-avenue-*`, `treasury`) so their blocks stay untouched while the
  seasonal biome still covers them (no rain holes), and keep `blocksOnly: false`
  on weather-sensitive gameplay altars (`windmill-altar`). Stay disjoint from
  companion overlays, preserve existing column ordering when extending an active
  overlay, and publish a Before/After render via `toolkit artifacts publish` for
  visual sign-off before shipping.

```bash
bunx turbo run typecheck lint --filter=@shepherdjerred/the-storm
```
