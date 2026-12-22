---
title: Alerts and incident history
description: Alertmanager remains authoritative for live alert state, while Alerts adds durable history, a dashboard, bounded Grafana previews, and Mail opening email.
---

Alerts is the human-facing ledger for the homelab's Alertmanager data.
It adds history and browsing without becoming an on-call system or taking over
routing, grouping, inhibition, silences, or current-state authority.

## System map

```mermaid
flowchart LR
  accTitle: Alert routing and durable history
  accDescr: Alertmanager remains authoritative for live state. Its authenticated webhook and snapshots feed Hub's PostgreSQL 18 database; the dashboard, read-only API, toolkit, Grafana previews, and Mail opening email use that ledger. Alertmanager also submits fallback mail to Mail over STARTTLS.

  AM[Alertmanager\nrouting and live state]
  LEDGER[Alerts service\nwebhook and reconciliation]
  DB[(PostgreSQL 18\nalert-dashboard-postgresql)]
  UI[Dashboard and\nread-only APIs]
  CLI[toolkit alerts]
  GRAFANA[Grafana previews\nPrometheus Loki Tempo]
  MAIL["@shepherdjerred/mail\nopening and fallback email"]

  AM --> LEDGER
  LEDGER --> DB
  DB --> UI
  UI --> CLI
  LEDGER --> GRAFANA
  LEDGER -->|"/v1/messages :7371"| MAIL
  AM -->|"STARTTLS :25 mail-fallback"| MAIL
```

## Current deployment boundary

Hub (`alert-dashboard`) owns durable incident history and sends grouped opening
emails for ordinary warning and critical alerts through its PostgreSQL outbox
over `@shepherdjerred/mail`'s HTTP API (`POST /v1/messages` on `:7371`, with
`alert-dashboard-email-enabled` on by default). Alertmanager's `alerts` receiver
delivers webhook events to Hub without duplicating email, while `mail-fallback`
retains an independent notification path for alerts that diagnose Hub or its
webhook.

A third receiver, `incidents`, copies a curated set of Delivery alerts to Hub's
Incidents module at `/api/incidents/alertmanager`. The module opens, attaches
to, and clears incidents from them through its
[curated rule table](packages/incidents/src/shared/alert-rules.ts) and
[webhook mapping](packages/incidents/src/domain/alertmanager.ts). The route and
its alertname list live in
[`incidents-alerts.ts`](packages/homelab/src/cdk8s/src/resources/argo-applications/observability/incidents-alerts.ts),
which
[`incidents-alerts.test.ts`](packages/homelab/src/cdk8s/src/resources/argo-applications/observability/incidents-alerts.test.ts)
keeps equal to that rule table.
[`prometheus.ts`](packages/homelab/src/cdk8s/src/resources/argo-applications/observability/prometheus.ts)
places the route first with
`continue: true`, so those alerts still reach `alerts`, `mail-fallback`, or
`null` exactly as they would without it. The
[rendered-route tests](packages/homelab/src/cdk8s/src/resources/monitoring/alertmanager-routing.test.ts)
prove that removing the route changes no other receiver.

Alertmanager's `mail-fallback` receiver does not use that HTTP API. It submits
mail through `@shepherdjerred/mail`'s `:25` SMTP listener and requires `STARTTLS`
with cluster-CA validation — see [Mail SMTP TLS](/explanation/homelab/mail-smtp-tls/).
Both the dashboard outbox and `mail-fallback` send operator alert mail from
`Hub Alerts <alerts@sjer.red>` to `alerts@sjer.red`, while operational summaries
use `Hub Digest <digests@sjer.red>` to `digests@sjer.red`. The retired
`claude@sjer.red` and `dependencies@sjer.red` mailboxes are no longer used.

[`prometheus.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/argo-applications/observability/prometheus.ts)
mounts `ops-email.tmpl` from
`packages/homelab/src/cdk8s/src/resources/argo-applications/observability/alertmanager-email-template.ts`
onto `mail-fallback`. Fallback messages therefore keep the shared console
look and plain-English layout even while Hub is unreachable. The template takes
its colours from the ops-model email palette (itself pinned to the console-ui
tokens), picks per-severity colour with static classes or fixed branches rather
than template actions inside styles, and shows a status dot with a severity
group heading per run of alerts.

## Why email notifies while Hub holds the evidence

Inbox volume degrades when routine clear checks, operational digests, and alert
notifications compete for attention or embed sprawling raw logs. Hub's
`/reports` explorer unifies scheduled Temporal reports, daily and weekly
operational digests, ad-hoc agent task runs, and incident outbox mail in one
durable PostgreSQL ledger
([`schema.prisma`](https://github.com/shepherdjerred/monorepo/blob/main/packages/alert-dashboard/prisma/schema.prisma)).

Separating notification from inspection lets each medium do one job well.
Unchanged clear daily checks and consecutive healthy daily digests stay quiet in
Mail while still recording fresh heartbeats and 30-day Pacific history in Hub.
When an email does send — for an incident opening, an automated pull request, or
a weekly review — it stays concise and links straight to Hub for raw collector
commands, excerpts, passing checks, sibling runs, and linked alert occurrences.
See [Temporal report emails](/reference/temporal-report-emails/) for the
schedule, routing, quiet-suppression, and deep-link contracts.

## PostgreSQL persistence boundary

Hub stores its alert ledger, ops snapshots, facets, report/digest archives, and
365-day LLM trace archive index in its own single-instance PostgreSQL 18 cluster
(`alert-dashboard-postgresql`, provisioned via `singleAppDatabase()` on a 32 GiB
`zfs-ssd-lz4` volume with Velero backups and `argocd.argoproj.io/sync-options:
Delete=false`). It runs through Prisma 7 (`@prisma/adapter-pg`) alongside the
separate PostgreSQL clusters owned by Hub's Incidents (`incidents-postgresql`)
and Security (`security-postgresql`) modules, with non-colliding credential
prefixes (`DB_*`, `INCIDENTS_DB_*`, `SECURITY_DB_*`) and dedicated
`NetworkPolicy` ingress/egress rules.

Hub previously moved from PostgreSQL to WAL-mode SQLite on a single-writer PVC
to cut operational surface when it was a standalone alert ledger. Consolidating
every TypeScript operator console onto the standard stack (see
[Console stack reference](/reference/console-stack/)) reversed that split:
PostgreSQL removes process-local write locking and the second raw SQLite file
for the LLM trace index, unifies backup and migration tooling across all
consoles, and lets Hub's web server run with no local data volume mount.

During step 1 of the cutover, the deployment keeps the `Recreate` strategy and
mounts the legacy `alert-dashboard-data` PVC `readOnly: true` exclusively on a
one-shot `sqlite-import` init container (after `prisma-migrate`). The importer
stages any legacy SQLite files (`alert-dashboard.db` and `llm-traces-index.db`,
including `-wal`/`-shm` companions) into `/tmp`, copies all 17 tables in one
PostgreSQL transaction, verifies exact row counts, field-level spot checks, and
Hub read-path parity, and records a `sqlite_cutover_state` completion marker so
subsequent restarts skip the import. Step 2 removes the legacy PVC only after
live parity and a Velero backup of the volume are confirmed.

## Operator workflow after activation

The UI provides active, suppressed, and historical occurrence views. The CLI
uses the same read-only API for focused checks:

```bash
toolkit alerts list --state open
toolkit alerts list --opened-from 2026-08-03T00:00:00Z --json
toolkit alerts list --resolved-from 2026-08-03T00:00:00Z --json
toolkit alerts show <occurrence-id>
```

An occurrence can resolve through a webhook or reconciliation; neither means a
human acknowledged or manually closed it. Alert acknowledgement, assignment,
manual resolution, silence management, paging, and on-call schedules are not
part of this service.

## Where to look

- Service and UI: `packages/alert-dashboard/`, which also serves the
  [operations overview](/explanation/homelab/operations-overview/).
- Deployment definitions: `packages/homelab/src/cdk8s/src/resources/alert-dashboard/`.
- Operator CLI: `packages/toolkit/src/handlers/alerts.ts`.
- Mail SMTP fallback TLS: [Mail SMTP TLS](/explanation/homelab/mail-smtp-tls/).
- Activation and retention work: Tracker.
