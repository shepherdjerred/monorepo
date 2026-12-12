---
title: First-party product analytics
description: Architecture, ingest and console boundaries, retention, and privacy rules for the self-hosted analytics service.
---

First-party product analytics runs inside the homelab as [`@shepherdjerred/analytics`](https://github.com/shepherdjerred/monorepo/tree/main/packages/analytics), storing web and backend product events in PostgreSQL and serving dashboards, funnels, retention, friction hotspots, and sandboxed SQL over the tailnet.

Every registered site in [`config/analytics-sites.json`](https://github.com/shepherdjerred/monorepo/blob/main/config/analytics-sites.json) sends browser telemetry to `https://t.sjer.red`, while server-side emitters deliver directly over the cluster network. Separating public ingest from the private console keeps the attack surface narrow while giving Hub, operators, and agents direct access to raw events and daily rollups.

## Split ingest and console boundary

The service listens on two isolated HTTP ports defined in [`packages/homelab/src/cdk8s/src/resources/analytics/index.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/analytics/index.ts).

```mermaid
flowchart TD
  accTitle: First-party analytics data flow
  accDescr: Browsers load t.js and post events to the public t.sjer.red Cloudflare Tunnel, which adds location headers and forwards to port 7461. In-cluster backends post directly to analytics-ingest on port 7461. Operators, Hub, and Temporal read the tailnet console and tRPC API on port 7460 backed by PostgreSQL.

  BROWSER["Browsers (14 sites)"] -->|"HTTPS + CF location headers"| EDGE["Cloudflare Tunnel (t.sjer.red)"]
  EDGE --> INGEST["Public ingest (port 7461)"]
  BACKENDS["In-cluster backends (Scout, Streambot, The Storm)"] -->|"ClusterIP"| INGEST
  INGEST --> PG[("PostgreSQL (monthly partitions + rollups)")]
  PG --> ADMIN["Tailnet console & tRPC API (analytics.tailnet-1a49.ts.net:7460)"]
  TEMPORAL["Temporal schedules (maintenance + Pinterest sync)"] -->|"bearer token"| ADMIN
  ADMIN --> HUB["Hub /product & toolkit analytics"]
```

- **Public ingest (`https://t.sjer.red`, port `7461`)** serves the lightweight browser tracker (`/t.js`) built by [`@shepherdjerred/analytics-client`](https://github.com/shepherdjerred/monorepo/tree/main/packages/analytics-client) and accepts `/v1/capture` plus PostHog-compatible `/capture/` and `/batch/` payloads in [`ingest-app.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/analytics/src/server/ingest-app.ts). It exposes no query, admin, or read routes.
- **In-cluster ingest (`http://analytics-ingest.analytics.svc.cluster.local:7461`)** carries server-to-server events from Scout, Streambot, and The Storm without hairpinning through Cloudflare.
- **Tailnet console and API (`https://analytics.tailnet-1a49.ts.net`, port `7460`)** serves the React console, tRPC query router ([`router.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/analytics/src/server/router.ts)), Prometheus `/metrics`, and bearer-authenticated internal endpoints for Temporal. Tailnet-only access removes the need for third-party API keys on read paths such as the [operations overview](/explanation/homelab/operations-overview/).

## Edge geolocation without storing IP addresses

Visitor country, region, and city come from Cloudflare's `add_visitor_location_headers` managed transform on the `sjer.red` zone ([`sjer-red.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab-cdktn/src/stacks/cloudflare/sjer-red.ts)). At ingest, [`geoip.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/analytics/src/domain/geoip.ts) extracts `CF-IPCountry`, `CF-Region`, and `CF-IPCity` for browser requests and discards the client IP address rather than persisting it.

Server-side captures from Scout, Streambot, and The Storm bypass Cloudflare and carry no visitor IP header, so backend events never receive spurious cluster-egress geolocation.

## Storage, retention, and read-only SQL

Raw events land in monthly range-partitioned PostgreSQL tables so old months drop cleanly without vacuum bloat. Two Temporal schedules in [`packages/temporal/src/schedules/analytics.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/temporal/src/schedules/analytics.ts) own background lifecycle work:

- **Daily maintenance** pre-creates upcoming monthly partitions, refreshes indefinite `analytics_daily_rollups`, and drops raw event partitions older than 24 months. Long-term trends stay queryable even after raw event partitions expire.
- **Pinterest Ads sync** pulls campaign metadata and daily performance metrics into PostgreSQL so landing-page attribution joins ad spend with on-site conversions inside the same database.

Ad-hoc queries from the SQL explorer and `toolkit analytics sql` run under a dedicated read-only PostgreSQL role (`analytics_ro`) behind [`sql-guard.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/analytics/src/domain/sql-guard.ts). Guarding queries at both the parser layer and the database permission layer ensures exploratory analysis can never mutate data or stall ingestion.

## Privacy boundaries by product

Browser tracking respects Do Not Track and Global Privacy Control across every site; a browser with either signal enabled sends nothing. Sites stay on first-party browser storage rather than rotating daily hashes so multi-day retention and returning-visitor cohorts remain accurate. No site runs third-party session replay.

Products with personal or sensitive workspace content enforce stricter client and server boundaries:

### Streambot

Streambot's web remote displays titles, search queries, Discord names, and channel names. Its [`telemetry/`](https://github.com/shepherdjerred/monorepo/tree/main/packages/streambot/src/web/client/telemetry) client disables autocapture and rage/dead-click tracking, rewrites every URL to a route pattern (such as `/album/:id`), and emits only closed-vocabulary events. The server mints a random analytics identifier per user rather than sending Discord IDs or media text.

### Scout for LoL

Scout measures guild activation without attaching Discord user identity to analytics. Each guild installation receives an opaque UUID in [`schema.prisma`](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/prisma/schema.prisma) that rotates on confirmed removal and reinstall, while signed-in browser visitors identify with a server-minted `User.analyticsUserId` rather than a Discord snowflake.

Events carry `guild_id` so browser sessions inside an authorized guild workspace join to backend installation milestones (install, first subscription, core outputs, and removal). The web app registers `guild_id` only after the server confirms viewer access and clears it on exit. Scout's published privacy policy ([`privacy.mdx`](https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/frontend/src/pages/privacy.mdx)) discloses this join; changing its shape requires updating that policy in the same change.

### The Storm

The Minecraft server records human gameplay sessions under an explicit `the-storm:<stage>:player:<Minecraft UUID>` identity, separate from website visitors. Citizens NPCs and automated bots are excluded. Payloads contain bounded feature names, game modes, timestamps, and durations, never chat, command arguments, coordinates, or IP addresses.

The plugin commits session checkpoints and outgoing events together in SQLite and delivers batches asynchronously over the in-cluster ingest endpoint ([`packages/the-storm`](https://github.com/shepherdjerred/monorepo/tree/main/packages/the-storm)). Intervals split at Pacific midnight so daily active and connected time remain accurate across long sessions and daylight-saving transitions.
