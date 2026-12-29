# Scout for League of Legends

A Discord bot that automatically tracks your friends' League of Legends matches, delivering notifications when games end and post-match reports with detailed statistics directly to your Discord server.

![Match Report Example](./assets/screenshots/match.png)

## Features

### Detailed Post-Match Reports

Automatically generated reports featuring:

- Complete performance statistics (KDA, damage, gold, CS)
- Champion portraits and item builds
- Team compositions with role indicators
- Ranked progress tracking with LP gains/losses
- Win/loss outcomes and match duration

### Competitions & Leaderboards

Create custom competitions with configurable criteria:

- **Season Support**: Align with League seasons (e.g., 2025 Split 1) or use custom dates
- **Edit Anytime**: Update competition details before they start
- **Multiple Criteria**: Most Wins, Highest Rank, Most Rank Climb, Highest Win Rate, etc.
- **Queue Filtering**: Track specific queues (Solo/Duo, Flex, Arena, ARAM) or all games
- **Leaderboards**: Automatically updated daily
- **Champion-Specific**: Create competitions for specific champions

### Arena Mode Support

Full support for League's Arena mode with detailed reports for current 18-player matches, plus legacy duo Arena reports, including:

- Complete statistics for all six teams of three with team KDA
- Augment icons showing selections throughout the match
- Final placements and performance metrics
- Optimized report layout for better readability

### League Classic Support

Scout treats League Classic as a first-class mode. Classic Rift games use
Riot's `JADE` champion IDs, pinned Classic portraits/loading art/splashes, and
the dedicated Classic loading-screen and report renderers. Normal League
matches continue to use the ordinary champion catalog and assets.

### Multi-Region Support

Track players across all League of Legends regions: NA, EUW, EUNE, KR, BR, LAN, LAS, TR, RU, OCE, JP, PH, SG, TH, TW, VN, ME.

## Getting Started

### 1. Install and configure Scout

Open the [Scout dashboard](https://scout-for-lol.com/app/), sign in with
Discord, add Scout to your server, and configure players and channels there.
The dashboard is the canonical place for setup, filters, queues, competitions,
reports, permissions, and audit history.

### 2. Try the lightweight Discord path

If you prefer to stay in Discord for a simple first test, run `/track` in the
notification channel with a Riot ID, region, and alias. `/list` shows the
current tracked players. Use the dashboard for anything beyond that happy path.

### 3. Enjoy Automatic Updates

Scout automatically checks for matches every minute and posts:

- Notifications when tracked players start matches
- Detailed reports when games end (2-5 minutes after completion)

## Lightweight Discord commands

- `/help` - Show the web-first workflow
- `/setup` - Open the recommended setup path
- `/status` - Check Scout's connection
- `/invite` - Add Scout to another server
- `/docs` - Open the documentation
- `/track` - Track one player in the current channel
- `/list` - List tracked players (read-only)
- `/scout ask` - Ask a private, saved Explore question in any production server;
  optionally post the frozen answer and chart to the channel

Continue `/scout ask` conversations in the web Explore UI. Discord questions
are one-shot and each command starts a new saved conversation.

## Technical Details

**Built With:**

- TypeScript + Bun runtime
- Rust + egui for the Windows/macOS Scout Client
- Discord.js for the bot framework
- Prisma (PostgreSQL) for application state
- tRPC for the backend ↔ web-app API contract
- React + Satori + resvg for report image generation
- DuckDB for the ScoutQL report query engine
- Zod for runtime validation

**Architecture:**

- Automatic Riot match polling plus paired local-client observations for data
  Riot omits, especially custom games, Clash, mastery, and challenges
- S3 (SeaweedFS) is the canonical store for raw match and prematch JSON
- A local DuckDB Parquet "report lake" derived from S3 powers ScoutQL
  scheduled/user-authored report queries
- Temporal schedules handle recurring maintenance (queue-window drift
  detection, marketing showcase refresh, image GC, champion-meta snapshot
  refresh)
- The frontend writes one Open Graph image per page. It keeps the original
  PNG unless a smaller encoding decodes to exactly the same pixels. Within a
  release, beta can reuse the verified production image when the rendering
  inputs match. It checks the stored bytes and the original pixel digest.
  The archive builder removes this private directory after both builds.
- The public champion pages (`/champions/`, `/champions/<slug>/`,
  `/champions/<slug>/<role>/`, `/champions/<slug>/<role>/vs/<opponent>/`) are
  static, built from the committed snapshot v2 (below) on the friendly design
  system: the index reads `index.json` and the champion files for its lane
  figures, a champion page its one champion file, a matchup page the two
  champions' files. A matchup page exists for exactly the opponents a champion file
  lists, and the champion page links only those.
  Every page states the patch, queue, rank bracket and the days its games were
  played; an API with nothing published yields an empty snapshot, which renders
  "No champion data yet" and hides the Champions navigation link.
  `CHAMPION_META_SNAPSHOT_FILE` points a build at another snapshot's
  `index.json` for rendering checks; the design audit uses the made-up fixture
  under `frontend/src/lib/champion-meta/__fixtures__/snapshot-v2/`, rewritten
  with `bun run scripts/write-champion-meta-fixture.ts` in `frontend`.
  `scout-champion-meta-weekly-refresh` regenerates the split snapshot from the
  production `/api/meta/v1` API and opens a PR when it changes. Minimum samples
  are the API's. It fails without writing when the new snapshot is empty or has
  fewer than 80% of the committed champions, since each missing one loses its
  page. On an unchanged patch the same limit applies to roles, which have their
  own pages. To accept a smaller snapshot, delete the committed directory and
  run the refresh by hand.
- Snapshot v2 splits the same numbers into one file per champion:
  `frontend/src/data/generated/champion-meta/` holds `index.json`
  and `champions/<slug>.json`, which carries its record against each opponent
  (`frontend/src/lib/champion-meta/snapshot-v2-schema.ts`). The refresh script
  writes it with `bun run refresh-champion-meta --origin <origin> --snapshot-dir
  <absolute path ending in champion-meta>` in `frontend`, using
  `champions/:id` and `matchups/:id`. The index states the patch, queue, rank
  bracket and lane window. The split files obey the size budget in
  `data/src/meta/snapshot-v2-budget.ts`, which `scripts/check-asset-sizes.ts`
  also enforces on what is committed.
  `--snapshot-dir` takes precedence when deployed workers also pass the legacy
  `--output` argument. The tracked `champion-meta.snapshot.json` placeholder is
  an input to those workers' content hash and Git staging. Use `--output
  <absolute path>` alone for an ad hoc single-file export. A refresh
  that would change more than 2,500 files (a PR carries at most 3,000) or break
  the size budget fails without writing and without a retry, naming AI-1031: the
  next step then is plan (b) there, publishing each snapshot as a
  content-addressed bundle in object storage and committing only a pointer.
- Scout beta bootstraps deterministic Workflow versioning with a capable stable
  image followed by a distinct credentialless candidate; the backend retains
  its embedded drain poller and all effectful Activity Workers until the
  candidate is promoted
- Queue-canary replay retains its original capability inventory behind a Temporal
  patch marker. New canaries use the current background-job contract; retired
  kinds are accepted only when replaying the corresponding unpatched history.
  New canaries probe each slot-budgeted Activity queue on its reserved
  `-probe` sibling queue, so real work holding a slot cannot fail a release.
  Unpatched histories keep probing the work queues.
- Applied migrations preserve database upgrade history. Current schemas exclude
  the retired economy, and migration removes its terminal delivery/work metadata
  while retaining Dare receipts and refusing unfinished or uncertain deliveries.
  Temporal wire aliases and historical result vocabulary remain solely for replay.
- analytics for privacy-scoped server-side product analytics
- CI builds and publishes the image; Delivery releases beta automatically and
  promotes prod with human approval

The [Scout explanation pages](../docs/wiki/src/content/docs/explanation/)
describe the report lake, custom games, and Temporal analysis boundaries.
[AGENTS.md](AGENTS.md) contains only the package invariants agents must always
apply.

**Architecture boundaries:**

Each Scout package that declares layers has an `architecture.config.ts` checked
by dependency-cruiser through `@shepherdjerred/architecture`. The cruise sees
only a package's own tree; see
[Architecture enforcement](../docs/wiki/src/content/docs/explanation/architecture-enforcement.md)
for the mechanism.

- `backend`: `configuration/`, `observability/`, `utils/` and `metrics/` sit
  underneath everything; `database/`, `storage/`, `report-store/`, `durable/`
  and `analytics/` do not reach into features or transports; `http/` reaches
  only its endpoint adapters (tRPC, Explore, reports, Dares, customs, Scout
  client, Temporal health). Features state which entry points and other features
  they may not import, and `owners` name the only importers of `index.ts`,
  `runtime/`, `testing/`, `voice/` and `explore-match/`. `league/`, `temporal/`
  and `scout-client/` have a rule each, and some modules in them a stricter one
  that adds to it. `architecture/test-only.ts` lists the layers that only another
  layer's tests may import. The `layers` list must equal the directories under `src/`, so a new directory is forbidden
  by every rule until it is named.
- `domain`: identity is a leaf, and the codec, artifacts, match-processing and
  notification slices keep their one-way order.
- `temporal`: `contracts` is a leaf, and the V2 activity, workflow, receipt and
  backfill contract modules may import only contract modules.
- `data`: `model/scoutql` depends only on `model/core` and `model/reports`.
  `model/legacy` is
  deliberately not a layer because it is being deleted.
- `report`: `html/shared` must not import a layout, and `assets` is a leaf.
- Type-only edge: `app` may `import type` from
  `@scout-for-lol/backend` (the tRPC router type) but not import values.
  The cruise does not see edges between packages, so
  `@typescript-eslint/no-restricted-imports` with `allowTypeImports` enforces
  it. The same ESLint config forbids `temporal`, `report` and `data` from
  importing the backend at all.

Every boundary has a negative fixture in the package's
`architecture-fixtures/` directory named `<from-layer>-<what>.ts`, and every
owner one named `owned-<rule>-<what>.ts`; a fixture may instead be named after
its rule, `<rule>.ts`. `backend` splits its rules and
fixtures into the groups in its `architecture/` directory.
`architecture-boundaries.test.ts` cruises the fixtures with the derived rules
and fails if any boundary lacks one that violates it; `bun run lint` runs
`check-architecture` against the real source.

**Domain boundaries:**

- Explore owns saved conversational queries, including `/scout ask`.
- Dares owns challenge viewing and management while retaining links to the
  authoring conversation.
- Raw S3 match data is canonical; the local DuckDB/Parquet report lake is
  derived and rebuildable.
- Managed custom games, local observations, and Riot ingestion retain distinct
  provenance. Riot remains preferred when both sources have a complete match.
- Dares freeze versioned SQL contracts and have no currency or financial effects.

**Project Structure:**

```text
packages/
  app/          - Vite + React SPA dashboard (scout-for-lol.com/app/)
  backend/      - Discord bot, tRPC/HTTP server, report lake, cron jobs
  data/         - Shared data models, schemas, and Data Dragon assets
  desktop/      - Pure-Rust egui Windows/macOS League observer
  docs-site/    - User documentation site
  frontend/     - Astro marketing site
  report/       - Match report image generation (React + Satori)
```

**Development:**

Run the local web app with:

```bash
bun run --filter='./packages/scout-for-lol' dev:web
```

The command first runs Turbo's dependency-aware build for the backend and SPA
workspace closures, then starts the existing development server. This prepares
runtime exports such as the LLM model catalog on a clean checkout while
preserving all arguments passed after `--`.

- `mise run check` runs typecheck, lint, format, and test across all packages;
  unused-code (knip) and duplication (jscpd baseline ratchet) gates run at the
  monorepo root (`bun run knip`, `bun run jscpd`)
- Type-safe with strict TypeScript; linting via ESLint + Prettier
- CI runs on Woodpecker for PRs and merges to main (verification, selected
  image builds, and release lanes); lefthook git hooks run staged-file checks
  locally

**Environment:**
The bot requires API tokens for Discord and Riot Games. In test mode (`NODE_ENV=test`), placeholder values are used automatically—no real tokens needed for development.

## Links

- **Website**: [scout-for-lol.com](https://scout-for-lol.com)
- **Documentation**: [scout-for-lol.com/docs](https://scout-for-lol.com/docs/)
- **What's New**: [scout-for-lol.com/whatsnew](https://scout-for-lol.com/whatsnew)
- **Add to Discord**: [Install Scout](https://discord.com/oauth2/authorize?client_id=1182800769188110366&scope=bot%20applications.commands&permissions=2148352)
- **GitHub**: [monorepo package](https://github.com/shepherdjerred/monorepo/tree/main/packages/scout-for-lol)
- **Support**: [Help and feedback](https://scout-for-lol.com/support)

## Privacy & Terms

Scout stores Riot IDs, aliases, Discord configuration, match history, and data
explicitly uploaded by a paired Scout Client. The client limits collection to
allowlisted gameplay, Clash, mastery, challenge, and replay resources; it does
not collect League chat, friends, store, or purchase data.

See [Privacy Policy](https://scout-for-lol.com/privacy) and [Terms of Service](https://scout-for-lol.com/tos) for details.
