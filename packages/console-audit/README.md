# console-audit

Check 5 of the console-ui consistency checks: a Vitest browser-mode suite
that opens every ops console's **built** client, served with its fixture
data, and asserts on the real page. It also writes the cross-app contact
sheet.

## What it checks

Each console's list and detail page, in light and dark, at 1280px and
375px (`src/console-audit.browser.test.ts`, rules in `src/checks.ts`):

- exactly one `h1`, inside the header bar (`.ui-header`), at 15px;
- body text in Inter at 13px;
- every rendered `table` is a `ui-table` with 30px head cells, 36px body
  rows and 32px `ui-table-group` rows; a row with a `data-wrap` cell may be
  taller (never shorter), a `ui-table-empty` row is any height, and a
  `data-stack` table on a phone (label/value lines) has no row heights;
- one 212px sidebar (`.ui-side`) above the 900px breakpoint;
- no horizontal page overflow;
- no `serious` or `critical` axe violations under the WCAG 2.2 AA tags
  (`axeViolations` from `@shepherdjerred/console-ui/testing/browser.ts`).

Headings and tables inside `[data-user-content]` (rendered artifact or user
content, such as an artifact's Markdown on an Artifacts board) are the
author's, not the console's, so the heading and table checks skip them. axe
still audits the whole page, user content included.

A workspace page (`data-page-type="workspace"` on its root, a full-bleed
canvas such as Artifacts' board and focused artifact) has no header bar and
no sidebar: it still needs exactly one 15px `h1`, anywhere on the page, and
every other check, but not the header-bar placement or the 212px sidebar.

## How consoles are served

`src/global-setup.ts` starts each console the way its own suite does
(`src/servers.ts`), each on a free port:

| Console                          | Server                                                    |
| -------------------------------- | --------------------------------------------------------- |
| Hub, Incidents, Security, Agents | `alert-dashboard/e2e/server.ts`, Hub's Playwright harness |
| Delivery                         | `delivery/e2e/server.ts` (shared test PostgreSQL)         |
| Tracker                          | `tracker/e2e/server.ts` (shared test PostgreSQL)          |
| Errors                           | `errors/src/server/dev.ts --fixture --no-vite`            |
| Go link                          | `golink/src/server/dev.ts --fixture` (in-memory links)    |
| Flags                            | `flags/src/index.ts`, in-memory store from the inventory  |
| Mail                             | `mail/src/index.ts`, seeded through its own send API      |
| Feeds                            | `feeds/src/fixture-server.ts`, canned RSS for every feed  |
| Charts and CI cache              | `dist/client` served statically, `?fixture=demo`          |
| Artifacts                        | `artifacts/e2e/serve-demo.ts`, its in-memory demo service |
| Experiments                      | `experiments/src/fixture-server.ts`, one experiment       |
| Test engine                      | `test-engine/src/fixture-server.ts`, the sample runs      |
| Analytics                        | `analytics/src/server/dev.ts --fixture --no-vite`         |

The audit starts each fixture process with `VERSION=console-audit`.
Readiness compares its HTML with the built index after substituting that
release for the console marker. A raw placeholder, another version or a
different client fails the check.

Each server sits behind a small proxy (`src/proxy.ts`) that removes
`X-Frame-Options` and any CSP `frame-ancestors`, adds the fixture operator
identity Flags and Feeds require, and serves axe-core on the console's own
origin. The test page loads the console in an iframe; Chromium runs with
web security and site isolation off so the test can read that cross-origin
document. Only this suite's headless browser is launched that way.

## Running it

```bash
bunx playwright install chromium   # once per machine
bunx turbo run test:browser --filter=@shepherdjerred/console-audit
```

Turbo builds every console client and generates the Prisma clients the
servers import first (`turbo.json`); the setup fails when a build is
missing. Screenshots, per-view results, server logs and the contact sheet
go to `.vitest/console-audit/`.
Open `contact-sheet/index.html` there; upload that folder as a PR demo with
`toolkit pr asset <PR> .vitest/console-audit/contact-sheet --markdown`.

The suite is a target of the browser lane
(`ci/scripts/selection/playwright-targets.ts`, `task: "test:browser"`). It
runs on main pushes that touch a console or console-ui, not on pull
requests.

## Adding a console

Add its server to `SERVERS` in `src/servers.ts`, its list and detail pages
to `CONSOLES` in `src/consoles.ts`, its id to `CONSOLE_IDS` in `src/views.ts`, its build to
`turbo.json`, and its package to the audit's synthetic dependencies in
`ci/scripts/selection/playwright-targets.ts` and the browser lane's
`changed` paths.
