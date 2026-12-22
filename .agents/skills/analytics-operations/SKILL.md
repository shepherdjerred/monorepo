---
name: analytics-operations
description: Query this repository's first-party web and product analytics — event schemas, dashboards, funnels, retention, UX friction hotspots, session timelines, live events, Pinterest attribution, and sandboxed read-only SQL — through toolkit analytics. Use for product analytics investigations, UX friction triage, or event acceptance checks.
---

# Analytics operations

`toolkit analytics` talks to the first-party `@shepherdjerred/analytics` service
over the tailnet (`https://analytics.tailnet-1a49.ts.net`, overridable with
`ANALYTICS_URL` or `--url`) with no credentials required. Every command prints
Markdown tables by default and supports `--json`.

## Schema-first querying

Always inspect the observed live schema before writing a funnel, retention, or
SQL query. Never guess event names or property keys from source alone:

```bash
toolkit analytics sites
toolkit analytics schema --site scout-prod --days 30
toolkit analytics overview --days 7
```

## Dashboards, funnels, retention, and attribution

Use the built-in dashboards and analytical verbs before dropping down to SQL:

```bash
toolkit analytics dashboard list
toolkit analytics dashboard show paid-acquisition --days 30
toolkit analytics dashboard show scout-growth --days 90
toolkit analytics pinterest --days 30
toolkit analytics ai-referrals --days 30
toolkit analytics ai-referrals --site sjer-red --days 30 --json
toolkit analytics funnel --steps get_started_click,guild_installed,first_subscription_created --window 7d --site scout-prod --days 30
toolkit analytics retention --cohort storm_session_started --return storm_feature_interacted --interval week --tz America/Los_Angeles --days 90 --site ts-mc
```

## UX friction triage

Trace rageclicks and dead clicks from hotspot to concrete session timeline, then
cross-check matching frontend/backend exceptions in `toolkit errors`:

```bash
toolkit analytics friction --site scout-prod --days 7
toolkit analytics session <sampleSessionId>
toolkit errors issues --project scout-for-lol --tab unresolved
```

## Sandboxed read-only SQL

`toolkit analytics sql` executes inside the `analytics_ro` PostgreSQL sandbox
(read-only transaction, 10s statement timeout, default `--limit 250`, max 1000).
Always query `resolved_events` (person-merged view) and `public_sites` — raw
`events`, `sites`, and `person_distinct_ids` are revoked from `analytics_ro`:

```bash
toolkit analytics sql "SELECT site_key, event, COUNT(*) AS n FROM resolved_events WHERE occurred_at >= NOW() - INTERVAL '7 days' GROUP BY 1, 2 ORDER BY 3 DESC" --format markdown --limit 50
toolkit analytics sql "SELECT site_key, hostname FROM public_sites ORDER BY 1" --format csv
```

## Production event acceptance

Source instrumentation, an accepted `/v1/capture` response, stored rows, and a
populated dashboard tile are separate acceptance claims. Prove live ingestion
directly after deployment:

```bash
toolkit analytics events --site scout-prod --event guild_installed --guild <guildId> --limit 20
toolkit analytics events --site streambot --distinct-id <id> --limit 20 --json
```

For live Pinterest Ads account inspection and campaign/Pin management (spend,
targeting, creatives, conversion tags, and the $10/day budget cap), use the
`pinterest-ads` skill (`toolkit pinterest`).
