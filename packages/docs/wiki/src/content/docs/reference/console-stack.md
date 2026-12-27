---
title: Console stack reference
description: The one library stack of the fifteen first-party operator consoles, its Rust and fixed-protocol exceptions, the shared Bun catalog, and the checks that hold each console to it.
---

The fifteen first-party operator consoles share one stack: Hub, Tracker,
Delivery, Errors, Flags, Analytics, Artifacts, Test engine, Mail, Feeds, Go
link, Charts, CI cache, Agents, and Experiments. The canonical surface inventory
lives in [`packages/ops-model/src/tool-links.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/ops-model/src/tool-links.ts)
and the stack rules in [`scripts/checks/console-stack-rules.ts`](https://github.com/shepherdjerred/monorepo/blob/main/scripts/checks/console-stack-rules.ts).
The shared look is [`@shepherdjerred/console-ui`](/reference/console-ui/); this
page lists the libraries underneath it.
[Why the consoles share one stack](/explanation/homelab/hosted-service-model/#one-stack-for-the-consoles)
gives the reasoning.

## The standard

| Layer                 | Standard                                                                                                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Router                | TanStack Router with code-based routes; every URL parameter is validated with Zod                                                                             |
| Browser data          | tRPC with TanStack Query through `@trpc/tanstack-react-query`                                                                                                 |
| First-party callers   | Typed tRPC clients for the toolkit, Temporal, CI lanes and other services                                                                                     |
| Server                | Hono on Bun, started through the shared server kit                                                                                                            |
| Error reporting       | `@shepherdjerred/bugsink-config` (credential-only scrubbing, full messages/cause chains, active OTel trace linkage) via `console-server` and `console-client` |
| Database              | Prisma on PostgreSQL                                                                                                                                          |
| Headless UI           | Base UI (`@base-ui/react`), through console-ui                                                                                                                |
| Tables                | TanStack Table, inside console-ui's `DataTable`                                                                                                               |
| Forms                 | TanStack Form with Zod                                                                                                                                        |
| Long lists            | TanStack Virtual                                                                                                                                              |
| Charts                | uPlot                                                                                                                                                         |
| Drag and drop         | dnd-kit                                                                                                                                                       |
| Markdown              | react-markdown with remark-gfm                                                                                                                                |
| Code editor           | Monaco                                                                                                                                                        |
| Dates                 | Temporal (`@js-temporal/polyfill`) for date math, `Intl` for display                                                                                          |
| Icons                 | lucide-react                                                                                                                                                  |
| Class names           | clsx, in console-ui only                                                                                                                                      |
| Validation            | Zod 4                                                                                                                                                         |
| Browser tests         | Vitest Browser Mode with axe for all browser and component tests (`jsdom` and `happy-dom` are retired); Playwright with axe stays for full-app flows          |
| Framework and tooling | React 19.3.1, Vite 8, TypeScript 6, Vitest 5                                                                                                                  |

## Exceptions

| Exception              | Applies to                                                                                                                                                                                 | What changes                                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| Rust server            | Charts, CI cache                                                                                                                                                                           | The server cannot serve tRPC or use Prisma. The client uses TanStack Query over REST with Zod. `rusqlite` stays |
| Fixed outside protocol | Sentry envelope ingest, SMTP, the Google Reader API, the Alertmanager webhook, the Helm repository, the Turborepo, Gradle and sccache caches, Go link redirects, health probes, `/metrics` | The endpoint keeps its REST or wire format; everything around it is tRPC                                        |
| File upload            | Tracker attachments, Artifacts uploads                                                                                                                                                     | Plain HTTP                                                                                                      |
| Other origins          | Artifacts' sandboxed content host and its in-cluster internal host                                                                                                                         | Served beside the console app through console-server's `otherHosts`, with their own headers and routes          |

## Banned alternatives

The check fails when a console declares one of these, unless the console's
allowlist entry names it.

| Replaced by              | Banned                                                                                                                                      |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| TanStack Router          | `react-router`, `react-router-dom`, `@remix-run/router`, `wouter`, `@reach/router`, `navigo`                                                |
| tRPC with TanStack Query | `swr`, `axios`, `ky`, `ofetch`, `got`, `node-fetch`, `superagent`                                                                           |
| uPlot                    | `recharts`, `echarts`, `echarts-for-react`, `chart.js`, `react-chartjs-2`, `d3`, `victory`, `apexcharts`, `plotly.js`, `@visx/*`, `@nivo/*` |
| Temporal and `Intl`      | `date-fns`, `dayjs`, `luxon`, `moment`, `moment-timezone`, `@date-fns/*`                                                                    |
| TanStack Form            | `react-hook-form`, `formik`, `final-form`, `react-final-form`                                                                               |
| Base UI                  | `@radix-ui/*`, `radix-ui`, `@headlessui/react`, `react-aria`, `react-aria-components`, `@react-aria/*`, `ariakit`, `@ariakit/*`             |
| TanStack Virtual         | `react-window`, `react-virtualized`, `react-virtuoso`                                                                                       |
| dnd-kit                  | `react-dnd`, `react-beautiful-dnd`, `@hello-pangea/dnd`                                                                                     |
| react-markdown           | `marked`, `markdown-it`, `showdown`, `snarkdown`                                                                                            |
| Plain CSS on console-ui  | `tailwindcss`, `@tailwindcss/*`, `styled-components`, `@emotion/*`, `goober`                                                                |
| Hono on Bun              | `express`, `fastify`, `koa`, `@hapi/hapi`                                                                                                   |
| Prisma on PostgreSQL     | `better-sqlite3`, `sqlite3`, `@libsql/client`, `@prisma/adapter-libsql`, `@prisma/adapter-better-sqlite3`                                   |

A Rust console's client also may not declare `hono`, `@hono/bun`,
`@trpc/server` or `prisma`.

## Required libraries

| Package kind        | Required                                                                                                                                                                                              |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TypeScript console  | The toolchain, `@tanstack/react-query`, `@tanstack/react-router`, `@trpc/client`, `@trpc/server`, `@trpc/tanstack-react-query`, `hono`, `@hono/bun`, `prisma`, `@prisma/client`, `@prisma/adapter-pg` |
| Rust console client | The toolchain, `@tanstack/react-query`, `@tanstack/react-router`                                                                                                                                      |
| `console-ui`        | `@base-ui/react`, `clsx`, `lucide-react`, `@tanstack/react-table`, `@tanstack/react-form`                                                                                                             |

A console that depends on `@shepherdjerred/console-server` counts as declaring
`hono`, `@hono/bun`, `@trpc/server` and `@trpc/client`. One that depends on
`@shepherdjerred/console-client` counts as declaring `@tanstack/react-query`,
`@tanstack/react-router` and the tRPC client libraries.

The toolchain is `react`, `react-dom`, `@types/react`, `@types/react-dom`,
`@vitejs/plugin-react`, `typescript`, `vite`, `vitest`, `zod` and
`lucide-react`.

## The Bun catalog

The root [`package.json`](https://github.com/shepherdjerred/monorepo/blob/main/package.json) declares a default `catalog` that holds one version of
every library in the standard. A console, `console-ui` and `ops-model` declare
those libraries as `"catalog:"`. Change a version in the catalog and run
`bun install`, which rewrites `bun.lock`. A catalogued library declared with its
own version fails the stack check.

Two kinds of library are outside the catalog:

| Library            | Why                                                                                        |
| ------------------ | ------------------------------------------------------------------------------------------ |
| `@playwright/test` | The `ci-playwright` image promotion rewrites each exact pin together with the image digest |
| `@types/bun`       | Pinned with the Bun toolchain, which moves in one change                                   |

Renovate does not read `catalog` in a root `package.json` natively, so a
JSONata custom manager in [`renovate.json`](https://github.com/shepherdjerred/monorepo/blob/main/renovate.json) extracts every entry. Mend-hosted
Renovate cannot run `bun install`, so a catalog bump leaves `bun.lock` stale
until someone refreshes it on the branch.

## The stack check

`bun run check-console-stack` runs
[`scripts/checks/check-console-stack.ts`](https://github.com/shepherdjerred/monorepo/blob/main/scripts/checks/check-console-stack.ts)
against each console's `package.json` and the root catalog, and prints one row
per deviation. The rules and the allowlist live in
[`scripts/checks/console-stack-rules.ts`](https://github.com/shepherdjerred/monorepo/blob/main/scripts/checks/console-stack-rules.ts).

| Deviation      | Meaning                                                        |
| -------------- | -------------------------------------------------------------- |
| `missing`      | The standard requires a library the package does not declare   |
| `banned`       | The package declares an alternative the standard replaces      |
| `uncatalogued` | The package declares a catalogued library with its own version |

Every deviation that exists today has an allowlist entry with a reason. The
allowlist only shrinks:

- A deviation with no entry fails the check.
- An entry whose deviation no longer exists fails the check, so the change that
  removes a deviation removes its entry in the same pull request.
- An entry names a package in the console list and carries a non-empty reason.

The service scaffolder writes the standard stack—including Errors reporting
(`@shepherdjerred/bugsink-config`, `console-server` `errorReporting`, and
browser startup initialization) and OpenTelemetry tracing—for a new console:
`toolkit service new --kind console ...` (or
`bun scripts/misc/new-service.ts --kind web --console`), which
[`scripts/misc/new-service-console.ts`](https://github.com/shepherdjerred/monorepo/blob/main/scripts/misc/new-service-console.ts)
implements. Repo-wide platform conventions (Errors, OTel, Flags, Analytics,
1Password, CDK8s, and schedulers) are enforced by
`bun run check-platform-conventions` (`toolkit check conventions`). See
[Add a hosted service](/how-to/add-a-hosted-service/).

### Error reporting

Every first-party hosted service, static site, native app, CLI, and standalone
package reports failures to Errors or carries a written exclusion:

- **Shared payload policy:** `@shepherdjerred/bugsink-config` keeps full error
  messages, cause chains, source lines, tags, and structured diagnostics
  (PostgreSQL, Prisma, SQLite, HTTP, and exit codes), attaches the active
  OpenTelemetry `trace_id`/`span_id`, and redacts only credentials (passwords,
  tokens, keys, cookies, authorization headers, and secrets in URLs) against the
  cross-language contract in
  [`contracts/scrub-cases.json`](https://github.com/shepherdjerred/monorepo/blob/main/packages/bugsink-config/contracts/scrub-cases.json).
  Request bodies, raw headers, and local variables are never sent.
- **Console wiring:** Bun consoles pass
  `errorReporting: consoleErrorReportingFromEnv()` to `createConsoleServer(...)`
  on the server and call `initConsoleBrowserErrors(...)` (or
  `initStaticBrowserErrors(...)` prior to `tool-links.ts` registration) before
  mounting React. Rust consoles initialize `errors_rust` on the server and the
  same browser helper on the client.
- **Coverage enforcement:**
  [`scripts/checks/error-reporting.ts`](https://github.com/shepherdjerred/monorepo/blob/main/scripts/checks/error-reporting.ts)
  validates every hosted catalog service in
  [`error-reporting-inventory.json`](https://github.com/shepherdjerred/monorepo/blob/main/scripts/checks/error-reporting-inventory.json),
  every non-library workspace in
  [`CAPABILITY_MATRIX`](https://github.com/shepherdjerred/monorepo/blob/main/scripts/checks/platform-conventions/matrix.ts),
  and every non-workspace directory under `packages/` via
  [`error-reporting/workloads.json`](https://github.com/shepherdjerred/monorepo/blob/main/scripts/checks/error-reporting/workloads.json).
  Every `"project"` entry must point to a source file with a real startup/init
  call (an import or `package.json` dependency alone fails). Remaining
  `"unverified"` entries are locked in the bidirectional shrinking allowlist
  [`unverified-allowlist.json`](https://github.com/shepherdjerred/monorepo/blob/main/scripts/checks/error-reporting/unverified-allowlist.json):
  new `"unverified"` entries fail CI, and stale entries fail until deleted.

### Tracing

Every hosted workspace exports traces: its CDK8s source calls `otelEnv()` and
`otlpEgress()`, and the console kit does the rest. The conventions check covers
each workspace, and the homelab fleet policy test each rendered container and
its egress. A container given the collector must also name the file it starts in
[`trace-entry-points.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/fleet-policy/trace-entry-points.ts);
the conventions check follows that file's imports to the code that starts
tracing. For a Rust service it searches every file beside `main.rs` instead, so
tracing code that nothing calls would pass. Neither search can see a runtime
flag that skips the call, so confirm a new service's traces in Tempo. Exceptions carry a reason and are listed in
[`rules.ts`](https://github.com/shepherdjerred/monorepo/blob/main/scripts/checks/platform-conventions/rules.ts)
and
[`debt-allowlists.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/fleet-policy/debt-allowlists.ts);
an entry that no longer applies fails until it is deleted.

## Related

- [Console UI reference](/reference/console-ui/)
- [Why the consoles share one stack](/explanation/homelab/hosted-service-model/#one-stack-for-the-consoles)
- [Add a hosted service](/how-to/add-a-hosted-service/)
