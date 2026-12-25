---
title: First-party analytics
description: Browser and product events are captured by the homelab analytics service, not an outside analytics vendor.
---

Product and site behaviour is recorded by the first-party analytics service.
Flags still decide whether a behaviour exists. Analytics only records what
already happened.

Public ingest is `t.sjer.red`. The ingest process serves the tracker bundle at
`/t.js` and accepts `POST /v1/capture`. The admin console and tRPC API stay on
the tailnet. Ports and the public origin are declared in
[`ingest-contract.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/analytics/src/shared/ingest-contract.ts);
the routes are in
[`ingest-app.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/analytics/src/server/ingest-app.ts).

Operator consoles report page and slow-call timings to the tailnet listener
instead. They are stored in their own table, so public ingest cannot write them
and they do not count as site traffic. The accepted names are in
`packages/ops-model/src/surfaces/console-telemetry-catalog.ts`.

## What a browser event may contain

Every registered site in
[`config/analytics-sites.json`](https://github.com/shepherdjerred/monorepo/blob/main/config/analytics-sites.json)
sends through that ingest origin. Streambot's
[`sanitizeUrl`](https://github.com/shepherdjerred/monorepo/blob/main/packages/streambot/src/web/client/telemetry/privacy.ts)
turns a same-site URL into its origin plus a route pattern and an external URL
into its origin only. Query strings, fragments, and another site's path are
dropped.

Visitor location comes from Cloudflare's country and city headers
(`CF-IPCountry`, `CF-IPCity`).
[`extractGeoIp`](https://github.com/shepherdjerred/monorepo/blob/main/packages/analytics/src/domain/geoip.ts)
keeps those two fields for browser events and never reads an IP address.
Region is not extracted.

Do Not Track and Global Privacy Control suppress the browser tracker. Product
instrumentation defines the properties and identifiers each event can carry.

## What the schedules do

Temporal keeps the warehouse current. Three schedules are declared in
[`analytics.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/temporal/src/schedules/analytics.ts):

- `analytics-maintenance` runs daily at 08:30 UTC and pre-creates partitions,
  prunes old rows, and refreshes rollups.
- `analytics-pinterest-sync` runs daily at 09:00 UTC and copies Pinterest Ads
  metrics into analytics.
- `analytics-storm-discord-invites-sync` runs hourly and records The Storm's
  per-surface Discord invite uses.

The daily Discord archive for The Storm (`discord-archive-daily-tsmc`) is a
fourth producer: after each snapshot it posts daily message, author, channel,
join and leave statistics and the member list to Analytics' internal ingest
(`discord_guild_daily`, `discord_channel_daily`, `discord_author_daily` and
`discord_member`). See
[Operate the Discord archive](/how-to/operate-discord-archive/#publish-stats-to-analytics).

Hub's product page reads the latest analytics facet from the ops snapshot.
Prometheus gauges `analytics_site_pageviews_24h`, `analytics_site_dau_24h`,
and `analytics_site_lcp_p75_ms` are the operational counters. A clean deploy
does not prove a browser event arrived. Live events in the analytics console
are the acceptance check.
