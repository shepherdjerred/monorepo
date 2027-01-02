# Scout design audit

The design audit exercises all 78 shipped Scout public, documentation, and app
routes through a deliberate 934-case matrix. Every route gets all four themes
on Chromium desktop, classic-light responsive coverage on Chromium tablet and
mobile, and modern-light coverage on WebKit desktop and mobile. The 31 visual
golden routes retain the complete four-theme, four-viewport Chromium matrix.
It is read-only: app forms are rendered and keyboard-tested, but no mutation is
submitted.

The deduplicated total is 312 all-route Chromium desktop cases, 156 all-route
classic-light Chromium tablet/mobile cases, 310 additional golden-route
Chromium theme/viewport cases, and 156 all-route modern-light WebKit
desktop/mobile cases.

Run the deterministic checks locally with:

```bash
bun run check:tokens
bun test src
```

Browser checks require the branch-built Scout surfaces. Set
`SCOUT_DESIGN_AUDIT_START_LOCAL_SERVERS=true` to have Playwright start the
public site, docs site, and app/backend, or set
`SCOUT_DESIGN_AUDIT_PUBLIC_URL`, `SCOUT_DESIGN_AUDIT_DOCS_URL`, and
`SCOUT_DESIGN_AUDIT_APP_URL` when the surfaces use existing origins. A single
origin can be supplied with `SCOUT_DESIGN_AUDIT_BASE_URL`.

Local audits go directly to Scout's loopback-only `/api/dev/login` route.
The redirect loads a neutral page and the audit checks the session cookie
before visiting the protected target with its error listeners attached.
Hosted checks still visit the login page first to resolve the app origin.
For local runs,
`SCOUT_DESIGN_AUDIT_START_LOCAL_SERVERS=true` boots the backend with
`SCOUT_DESIGN_AUDIT_LOCAL_BOOT=true` (scripts/dev/dev-web.ts) and needs no real
Discord bot token, Riot API key, or 1Password session — the audit never makes
a live Discord or Riot call. Each worktree and backend port gets a dedicated
database on the local Scout PostgreSQL server and a fixture directory under
`packages/backend/.design-audit-report-lake/`. The boot and seeder use those
targets even when `DATABASE_URL` or `REPORT_LAKE_DIR` is set. Choose distinct
backend and web ports when starting a second host boot. Beta runs use a fresh Discord OAuth flow with
`SCOUT_DESIGN_AUDIT_DISCORD_EMAIL`, `SCOUT_DESIGN_AUDIT_DISCORD_PASSWORD`, and
optionally `SCOUT_DESIGN_AUDIT_DISCORD_TOTP`. These values are runtime CI
secrets and must never be committed.

```bash
SCOUT_DESIGN_AUDIT_MODE=pr \
SCOUT_DESIGN_AUDIT_START_LOCAL_SERVERS=true \
SCOUT_DESIGN_AUDIT_DISCORD_ID=000000000000000001 \
bun run test:e2e
```

Chromium and WebKit are the supported browser engines; Firefox is deliberately
omitted.
`SCOUT_DESIGN_AUDIT_MODE=nightly` selects the scheduled validation boundary but
does not expand the browser matrix. `bun run test:e2e:ci` (`scripts/run-ci.ts`)
boots the three surfaces and the seeded backend itself and runs the 934 cases
exactly once across 16 sequential shards, one Playwright worker each, so each
process stays inside the 16 GiB pod limit. It uses the same deterministic
fixture and needs no external origins or Discord credentials. An explicitly
external or Beta audit must provide either one base URL or all three surface
URLs, plus dedicated read-only Discord credentials.

`test:e2e:ci` pins one instant for the whole run (`SCOUT_DESIGN_AUDIT_NOW`).
The seed dates recent games from it and the app server and browser use it, so
relative timestamps stay consistent across shards.

## CI

Woodpecker runs the audit in the pinned `ci-playwright` image
(`packages/woodpecker-config-extension/src/pipeline/lanes/scout-design-audit.ts`):

- `scout-design-audit-nightly` runs `test:e2e:ci` for the whole matrix as a
  workflow of the nightly extended request on main. A failure fails the request.
- `scout-design-audit-public`, `-docs`, and two parallel app shards (`-app-1`,
  `-app-2`) run on pull requests that touch a surface or its shared
  dependencies. The seeded backend and its boot, shared data, the design
  system, this package (including goldens), and the Playwright image select all
  surfaces. Each workflow checks its surface's `@golden` routes on Chromium
  desktop and mobile. The public and docs workflows proxy session requests to
  the seeded backend. The app workflows also start the SPA.

Preparation uses the same surface selection as the audit. Each shard installs
and builds prerequisites for its selected sites and the shared backend.
Both combined public and docs shards prepare both sites. With no selection,
the nightly and local runs still prepare all three surfaces.

The unsharded public-only CI check runs two Playwright workers in its existing
pod. Its golden routes read anonymous session state and use separate browser
contexts. Combined public and docs shards, app shards, nightly checks and
golden updates keep their existing worker counts.

`SCOUT_DESIGN_AUDIT_SURFACES`, `SCOUT_DESIGN_AUDIT_GOLDEN_ONLY`,
`SCOUT_DESIGN_AUDIT_PROJECTS` and `SCOUT_DESIGN_AUDIT_SHARD_COUNT` narrow
`test:e2e:ci` that way; `SCOUT_DESIGN_AUDIT_SHARDS=FIRST-LAST` runs only some of
its shards, which is how to split a full run across machines or resume one.

## Regenerate goldens

From a clean repository checkout with Docker running, run:

```bash
SCOUT_DESIGN_AUDIT_SURFACES=public \
SCOUT_DESIGN_AUDIT_PROJECTS=chromium-desktop \
bun run e2e:affected -- --scout-goldens
```

Omit the selection values to regenerate all Scout goldens. The runner uses
the repository's pinned `linux/amd64` Playwright image and persistent Bun
package cache. It boots the same selected surfaces as CI and applies only
changed screenshot PNGs to the host checkout after success. Review that
diff before committing. A failed run keeps its scratch checkout for inspection.
Ordinary audit invocations check existing snapshots. Explicit snapshot updates
require the pinned Linux image.
