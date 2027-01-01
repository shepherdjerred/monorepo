# Packages

One line per package. Each package's README owns its details; `AGENTS.md` files
hold only scoped invariants that agents must keep in context.

## Apps & services

| Package                                         | Description                                                                                               |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| [agents](agents/)                               | Central Agent Registry — fleet discovery, links, plans, transcripts, and Herdr priorities                 |
| [alert-dashboard](alert-dashboard/)             | Hub — snapshot overview, alert ledger, digest email, Grafana previews                                     |
| [analytics](analytics/)                         | First-party web & product analytics console, public ingest, UX friction timelines, and Pinterest sync     |
| [analytics-client](analytics-client/)           | Lightweight first-party browser (`/t.js`, ESM) and Node/Bun analytics SDK                                 |
| [arcade](arcade/)                               | Multi-game Discord arcade with dedicated streaming accounts, browser controllers, and per-game statistics |
| [artifacts](artifacts/)                         | Agent artifact review service: two-host isolated content, boards, threaded feedback, and `wait` delivery  |
| [browser](browser/)                             | First-party browser automation daemon, k8s stealth service, and typed client built on Patchright + tRPC   |
| [tracker](tracker/)                             | Issue tracker — teams, projects, board, session actors, votes, attachments and audit history              |
| [experiments](experiments/)                     | Experiment plans, evidence, and review decisions with a native Hub module                                 |
| [delivery](delivery/)                           | Deployment catalog, immutable version sets, approvals, and durable release execution                      |
| [golink](golink/)                               | Tailnet shortlink service with live cluster/platform dynamic aliases and manual overrides                 |
| [feeds](feeds/)                                 | Tailnet feed listing console and isolated NetNewsWire Reader API over SQLite + FTS5                       |
| [flags](flags/)                                 | Deployment flag documents, credentialless evaluation, and operator edits                                  |
| [errors](errors/)                               | First-party Sentry-envelope error tracker with Hub console UI, Bugsink import, and Tracker AI linking     |
| [incidents](incidents/)                         | Hub incident records — single commander claims, dispatch leases, and Alertmanager/main-ci auto-open       |
| [merge](merge/)                                 | Hub merge queue, PostgreSQL reservations and ordered GitHub landing records                               |
| [security](security/)                           | Hub security surface ledger — projects, submodules, attack-surface points, findings, scans, and learnings |
| [mail](mail/)                                   | Outbound mail broker — SQLite WAL outbox, REST submission API, cluster STARTTLS SMTP, and console UI      |
| [charts](charts/)                               | Helm chart registry (`index.yaml`, `/api/charts*`, SQLite WAL index) and read-only console UI             |
| [ci-cache](ci-cache/)                           | Streaming Rust remote cache for Turborepo (`/v8/*`), Gradle (`/cache/*`), and `sccache` WebDAV            |
| [glitter-boys-launcher](glitter-boys-launcher/) | Native Rust/egui game installer and launcher for Windows x64                                              |
| [llm-gateway](llm-gateway/)                     | Rust LLM reverse proxy (`:7480`) and CONNECT forward proxy (`:8080`) with policy, OTLP, and S3 archival   |
| [media](media/)                                 | Unified media requests, acquisition policies, library lifecycle, and household retention                  |
| [scout-for-lol](scout-for-lol/)                 | Discord bot tracking friends' League of Legends matches with rich post-game reports                       |
| [starlight-karma-bot](starlight-karma-bot/)     | Discord karma bot — points, leaderboards, scheduled recaps                                                |
| [macos-machine-vitals](macos-machine-vitals/)   | Native macOS menu bar app for machine vitals and process diagnostics                                      |
| [macos-cross-compiler](macos-cross-compiler/)   | Public Docker images that build macOS, iOS, and Catalyst apps on Linux                                    |
| [temporal](temporal/)                           | Temporal worker: scheduled automation, agent tasks, homelab audits, PR-opening refreshes                  |
| [test-engine](test-engine/)                     | Test analytics console and ingestion service for CI test runs, flakiness, and coverage                    |
| [storm-account](storm-account/)                 | Web player settings and account sessions for The Storm, with a private Minecraft sync listener            |
| [storm-brain](storm-brain/)                     | LLM classify/triage brain for The Storm's AI staff agent (Bun + Hono)                                     |
| [storm-forum](storm-forum/)                     | XenForo runtime, owned community portal, release configuration and Activity worker                        |
| [storm-livemap](storm-livemap/)                 | First-party Concept C LiveMap UI driving BlueMap 5.29's WebGL engine with Storm theme and auto-locate     |
| [storm-stats](storm-stats/)                     | Plan-style player and gameplay analytics for The Storm (`stats.ts-mc.net` + tailnet staff views)          |
| [storm-theme](storm-theme/)                     | Shared Storm calendar, palettes, artwork, preferences, and social-card renderer                           |

| [orange](orange/) | Orange (web, bun) |

| [antispam](antispam/) | Antispam (console, bun) |
| [finance](finance/) | Finance (web, bun) |
| [mailbox](mailbox/) | Mailbox (web, bun) |

| [support](support/) | Support (console, bun) |

## Discord streaming

| Package                                               | Description                                                                     |
| ----------------------------------------------------- | ------------------------------------------------------------------------------- |
| [discord-plays-core](discord-plays-core/)             | Shared engine for the Discord Plays projects (streaming, web server, bot entry) |
| [discord-plays-mario-kart](discord-plays-mario-kart/) | Cooperative Mario Kart 64 played from Discord via a headless N64 emulator       |
| [discord-plays-pokemon](discord-plays-pokemon/)       | Discord Plays Pokémon — headless emulator + Go-Live stream                      |
| [discord-plays-web](discord-plays-web/)               | Shared browser code for the Discord Plays web UIs (live feed, input, bootstrap) |
| [discord-stream-lifecycle](discord-stream-lifecycle/) | XState v5 machines managing Go-Live sessions, userbot pools, and playback       |
| [discord-user-gateway](discord-user-gateway/)         | Minimal zero-extra-dep Discord Gateway v9 client for voice and Go-Live userbots |
| [discord-video-stream](discord-video-stream/)         | Maintained fork of `@dank074/discord-video-stream` powering the Go-Live stack   |
| [streambot](streambot/)                               | Discord video streaming orchestrator with per-guild sessions and token leases   |

## TaskNotes

| Package                                   | Description                                                       |
| ----------------------------------------- | ----------------------------------------------------------------- |
| [facet-protocol](facet-protocol/)         | Canonical wire protocol, codegen (Swift/TS/C#), and design tokens |
| [tasknotes-macos](tasknotes-macos/)       | Facet for macOS — native SwiftUI app with SQLite sync             |
| [tasknotes-server](tasknotes-server/)     | Facet sync server (Bun + Hono + PostgreSQL/Prisma)                |
| [tasknotes-web](tasknotes-web/)           | Facet in the browser — Inbox, Today, Upcoming, and the inspector  |
| [tasknotes-windows](tasknotes-windows/)   | Facet for Windows — native WinUI 3 app with SQLite sync           |
| [tasks-for-obsidian](tasks-for-obsidian/) | Facet for iOS — native SwiftUI app and widget over `TaskNotesKit` |

## Iris

| Package                         | Description                                                                        |
| ------------------------------- | ---------------------------------------------------------------------------------- |
| [iris-daemon](iris-daemon/)     | Personal assistant daemon combining `iris-brain`, Seatbelt sandbox, and approvals  |
| [iris-ios](iris-ios/)           | Iris for iPhone with a WebKit shell, Share extension, haptics and native push      |
| [iris-protocol](iris-protocol/) | Shared Zod 4 wire contracts for Iris messages, stream events, UI nodes, and broker |
| [iris-ui](iris-ui/)             | Streaming JSX compiler, Web Worker sandbox, and safe Markdown renderer for Iris    |
| [iris-web](iris-web/)           | Iris web frontend served by `iris-daemon` with Home stream, topics, and approvals  |

## Websites

| Package                                         | Description                                                    |
| ----------------------------------------------- | -------------------------------------------------------------- |
| [sjer.red](sjer.red/)                           | Personal website (Astro)                                       |
| [statically-typed](statically-typed/)           | Minimal Berkeley Mono anchor page with a Bun build             |
| [resume](resume/)                               | LaTeX resume, built and deployed from CI                       |
| [stocks-sjer-red](stocks-sjer-red/)             | PC-component investment portfolio tracker (Astro)              |
| [landing-pages](landing-pages/)                 | Shared landing pages at `public.ts-mc.net` (Astro)             |
| [cooklang-rich-preview](cooklang-rich-preview/) | Marketing site for the Cooklang Rich Preview Obsidian plugin   |
| [glitter-boys](glitter-boys/)                   | Glitter Boys homepage and game setup guides (Astro/Starlight)  |
| [glitter](glitter/)                             | Glitter Boys friend-group site                                 |
| [cross-compilers-site](cross-compilers-site/)   | Marketing site for the macOS and Windows cross-compiler images |
| [ts-mc-docs](ts-mc-docs/)                       | The Storm player documentation (Starlight)                     |

## Libraries

| Package                                           | Description                                                                                 |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| [agent-identity](agent-identity/)                 | Canonical agent identity schemas, environment detection, header codecs, and registry client |
| [BSC manifest](better-skill-capped-manifest/)     | Skill Capped catalog contract shared by the site and daily publisher                        |
| [astro-opengraph-images](astro-opengraph-images/) | Astro integration generating Open Graph images (published to npm)                           |
| [webring](webring/)                               | RSS-fed webring component (published to npm)                                                |
| [code-review](code-review/)                       | Provider-neutral PR review-signal library (Codex, Greptile) behind the CI gate              |
| [config](config/)                                 | Layered Zod-typed configuration resolver (`flag -> env -> file -> default`) with provenance |
| [errors-go](errors-go/)                           | Shared first-party Go Errors client targeting the Sentry-envelope protocol                  |
| [errors-rust](errors-rust/)                       | Shared first-party Rust Errors SDK targeting the Sentry-envelope protocol                   |
| [errors-swift](errors-swift/)                     | Lightweight first-party Swift Errors client targeting the Sentry-envelope protocol          |
| [feature-flags](feature-flags/)                   | OpenFeature adapter for `@shepherdjerred/flags` supplying typed runtime configuration       |
| [oxlint-config](oxlint-config/)                   | Shared Oxlint configuration, custom rules, and `.astro` ESLint bridge                       |
| [swift-config](swift-config/)                     | Shared SwiftLint base configuration (`.swiftlint.base.yml`) for Swift packages              |
| [temporal-observability](temporal-observability/) | Shared OpenTelemetry tracing adapters for Temporal clients, activities, and workflows       |
| [version-catalog](version-catalog/)               | Upstream dependency and toolchain version catalog (`catalog.json`) and validator            |
| [architecture](architecture/)                     | Shared dependency-cruiser harness enforcing module and layer boundaries                     |
| [glitter-context](glitter-context/)               | Typed friend-group context data (people, lore, style cards)                                 |
| [home-assistant](home-assistant/)                 | Type-safe Home Assistant client + schema codegen                                            |
| [llm-models](llm-models/)                         | Language-neutral LLM model catalog (JSON + schema) with upstream pricing sync               |
| [llm-observability](llm-observability/)           | LLM tracing/metrics: OTel wrappers + S3 span-body archive                                   |
| [llm-policy](llm-policy/)                         | Declared `llm-gateway` virtual keys and budgets, and the plan that compares them to live    |
| [llm-runtime](llm-runtime/)                       | Shared AI SDK LLM runtime: validated structured outputs, moderation, and usage              |
| [s3-signed-request](s3-signed-request/)           | Minimal AWS Signature V4 S3 client for signed GET, HEAD, and PUT requests                   |
| [loaded](loaded/)                                 | `Loaded<T>` renderability algebra + `LoadingBlock` for async UI state                       |
| [console-audit](console-audit/)                   | Browser audit and contact sheet of every ops console's built client                         |
| [console-client](console-client/)                 | Console kit, browser half: TanStack Query, tRPC bindings and router adapters                |
| [console-server](console-server/)                 | Console kit, server half: Hono on Bun with health, metrics, identity and tRPC               |
| [console-ui](console-ui/)                         | Shared console shell, components and colour tokens for the ops consoles                     |
| [ops-clients](ops-clients/)                       | Zod-validated upstream clients for the ops snapshot collector                               |
| [ops-model](ops-model/)                           | Ops snapshot contract, severity policy, and the service catalog                             |
| [otel-rust](otel-rust/)                           | OTLP request tracing for first-party Rust services                                          |
| [otel-ts](otel-ts/)                               | Shared OpenTelemetry `NodeSDK` trace bootstrap for first-party TypeScript services          |
| [prisma-migrator](prisma-migrator/)               | Lightweight PostgreSQL migration runner compatible with Prisma `_prisma_migrations` for AOT |
| [errors-config](errors-config/)                   | Shared first-party Errors data collection, scrubbing, and OTel policy                       |
| [text](text/)                                     | Grapheme-safe truncation and chunking for user-facing text                                  |
| [script-kit](script-kit/)                         | Self-contained Temporal replay and commit-message script helpers                            |
| [voice-assistant](voice-assistant/)               | Shared wake-word voice pipeline (local cascade + OpenAI Realtime turn)                      |

## Plugins & extensions

| Package                                         | Description                                                                      |
| ----------------------------------------------- | -------------------------------------------------------------------------------- |
| [better-skill-capped](better-skill-capped/)     | Web client rebuilding Skill Capped's catalog UI                                  |
| [browser-feedback](browser-feedback/)           | Chrome MV3 extension capturing screenshots, annotations, and traces into Tracker |
| [cooklang-for-obsidian](cooklang-for-obsidian/) | Obsidian plugin rendering `.cook` recipes with rich previews                     |
| [the-storm](the-storm/)                         | Paper plugin for The Storm (ts-mc.net) Minecraft server                          |

## Infrastructure & tooling

| Package                                                     | Description                                                                    |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------ |
| [homelab](homelab/)                                         | Kubernetes homelab: Talos, cdk8s, OpenTofu, ArgoCD                             |
| [homelab-cdktn](homelab-cdktn/)                             | CDK Terrain app that synthesizes homelab OpenTofu stacks to committed JSON     |
| [mc-build](mc-build/)                                       | Minecraft block registry, schematics, build DSL, lint, and offline renderer    |
| [mc-harness](mc-harness/)                                   | Minecraft sandboxes, MCBridge client, and the daemon behind `toolkit mc`       |
| [unix-socket-daemon](unix-socket-daemon/)                   | Shared unix-socket HTTP daemon scaffolding (serve, idle TTL, PID identity)     |
| [test-postgres](test-postgres/)                             | Shared local PostgreSQL 18 test server, hash-scoped templates, and owner sweep |
| [hkctl](hkctl/)                                             | Development-signed Apple HomeKit command-line app (Mac Catalyst)               |
| [terraform-provider-apple](terraform-provider-apple/)       | OpenTofu provider for Apple Developer Portal, ASC, CloudKit, and Xcode Cloud   |
| [terraform-provider-asuswrt](terraform-provider-asuswrt/)   | Terraform/OpenTofu provider for Asuswrt-Merlin routers                         |
| [toolkit](toolkit/)                                         | CLI developer tools (`pr`, `alerts`, `errors`, `grafana`, `discord`, …)        |
| [woodpecker-config-extension](woodpecker-config-extension/) | Dynamic Woodpecker CI configuration extension generating repository pipelines  |
| [windows-cross-compiler](windows-cross-compiler/)           | Linux images that cross-compile C, C++, Rust, .NET, and WinUI/MSIX for Windows |
| [pr-fleet-controller](pr-fleet-controller/)                 | AI SDK controller that drives the open-PR fleet with a live dashboard          |
| [release-tools](release-tools/)                             | release-please wrapper for the release lane                                    |
| [native-release](native-release/)                           | Shared Apple and Windows code-signing helpers for native release lanes         |
| [dotfiles](dotfiles/)                                       | Dotfiles & shell config (chezmoi source)                                       |
| [dotfiles-windows](dotfiles-windows/)                       | Windows PC chezmoi source: shell, configs, winget software record              |
| [fonts](fonts/)                                             | Berkeley Mono Nerd Fonts patcher                                               |

## Learning & reference

| Package                 | Description                                      |
| ----------------------- | ------------------------------------------------ |
| [anki](anki/)           | Anki decks generated from markdown study notes   |
| [leetcode](leetcode/)   | Local LeetCode search engine (FTS5 + embeddings) |
| [docs/wiki](docs/wiki/) | Human-first public systems wiki                  |
