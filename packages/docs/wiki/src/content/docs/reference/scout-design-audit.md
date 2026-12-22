---
title: Scout design-audit reference
description: Flags, local endpoints, fixture paths, and browser modes for the Scout design audit.
sidebar:
  order: 24
---

Use this page as the source of truth for the Scout design-audit interface. The
[run guide](/how-to/run-scout-design-audit/) explains the procedures.

## Environment flags

| Flag                                         | Values            | Purpose                                                                                    |
| -------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------ |
| `SCOUT_DESIGN_AUDIT_MODE`                    | `pr`, `nightly`   | Select the ad hoc or scheduled validation boundary; both use the same browser matrix.      |
| `SCOUT_DESIGN_AUDIT_START_LOCAL_SERVERS`     | `true`            | Start the local marketing, docs, and app services from Playwright.                         |
| `SCOUT_DESIGN_AUDIT_BASE_URL`                | URL               | Use one existing origin for all public, docs, and app routes.                              |
| `SCOUT_DESIGN_AUDIT_PUBLIC_URL`              | URL               | Existing marketing-site origin when local servers are disabled.                            |
| `SCOUT_DESIGN_AUDIT_DOCS_URL`                | URL               | Existing docs-site origin when local servers are disabled.                                 |
| `SCOUT_DESIGN_AUDIT_APP_URL`                 | URL               | Existing app origin when local servers are disabled.                                       |
| `SCOUT_DESIGN_AUDIT_SURFACES`                | `public,docs,app` | Register only these surfaces' routes; `scripts/run-ci.ts` boots only their servers.        |
| `SCOUT_DESIGN_AUDIT_GOLDEN_ONLY`             | `true`            | Keep only the `@golden` routes.                                                            |
| `SCOUT_DESIGN_AUDIT_PROJECTS`                | Project names     | Run only these Playwright projects (for example `chromium-desktop`).                       |
| `SCOUT_DESIGN_AUDIT_SHARD_COUNT`             | `1` to `16`       | Divide the cases into this many shards for `test:e2e:ci`; defaults to `16`.                |
| `SCOUT_DESIGN_AUDIT_SHARDS`                  | `FIRST-LAST`      | Run only these shards of the count, to split or resume an audit; defaults to all.          |
| `SCOUT_DESIGN_AUDIT_UPDATE_GOLDENS`          | `changed`         | Rewrite only the goldens whose pixels differ, through `test:e2e:ci`; unset in CI.          |
| `SCOUT_DESIGN_AUDIT_NOW`                     | ISO-8601 instant  | Clock shared by the seed, app server, and browser. Defaults to the start of `test:e2e:ci`. |
| `SCOUT_DESIGN_AUDIT_GUILD_ID`                | Discord server ID | Fixture guild identifier; defaults to the committed fixture value.                         |
| `SCOUT_DESIGN_AUDIT_DISCORD_ID`              | Discord user ID   | Authenticated fixture user; defaults to the committed fixture value.                       |
| `SCOUT_DESIGN_AUDIT_PLAYER_ALIAS`            | Alias             | Fixture player alias; defaults to `Scout Classic`.                                         |
| `SCOUT_DESIGN_AUDIT_COMPETITION_ID`          | Positive integer  | Fixture competition identifier; defaults to `1`.                                           |
| `SCOUT_DESIGN_AUDIT_REPORT_ID`               | Positive integer  | Fixture report identifier; defaults to `1`.                                                |
| `SCOUT_DESIGN_AUDIT_EXPLORE_CONVERSATION_ID` | Conversation ID   | Explore fixture conversation identifier.                                                   |
| `SCOUT_DESIGN_AUDIT_EXPLORE_SHARE_TOKEN`     | Share token       | Explore shared-route token.                                                                |

When local boot is enabled, the backend also receives
`SCOUT_DESIGN_AUDIT_LOCAL_BOOT=true` internally. It selects the dedicated
design-audit database and skips external Discord and production credentials.

## Local endpoints

| Service   | URL                           | Role                  |
| --------- | ----------------------------- | --------------------- |
| Marketing | `http://127.0.0.1:4321/`      | Public Scout routes   |
| Docs      | `http://127.0.0.1:4322/docs/` | Scout documentation   |
| Backend   | `http://127.0.0.1:3000/trpc/` | Dev-login API         |
| App       | `http://localhost:5180/app/`  | Scout web application |

The browser configuration lives at
`packages/scout-for-lol/packages/design-audit/playwright.config.ts`.

The marketing site is started with `CHAMPION_META_SNAPSHOT_FILE` set to the
fixture snapshot's `index.json`
(`packages/scout-for-lol/packages/frontend/src/lib/champion-meta/__fixtures__/snapshot-v2/champion-meta/`),
so the `/champions/`, `/champions/ahri/middle/` and
`/champions/ahri/middle/vs/syndra/` routes render made-up data
instead of whatever the committed snapshot holds. An external marketing origin
must be built the same way for those three routes to exist.

## Browser matrix

| Coverage boundary                                 |   Cases |
| ------------------------------------------------- | ------: |
| All routes, four themes, Chromium desktop         |     312 |
| All routes, classic-light, Chromium tablet/mobile |     156 |
| Additional golden-route Chromium combinations     |     310 |
| All routes, modern-light, WebKit desktop/mobile   |     156 |
| **Total**                                         | **934** |

The 31 golden routes cover all four themes and all four Chromium viewports.
Firefox is not part of the supported browser boundary.

## CI lanes

The workflows run `test:e2e:ci` in the pinned `ci-playwright` image. The public
and docs sites proxy session requests to the seeded backend. The app check
also boots the SPA. A changed or missing golden fails its case.

| Lane                                                                                                           | Runs                                                                                                                                                 | Cases                                                                                        | Failure                                         |
| -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `scout-design-audit-nightly`                                                                                   | Nightly extended request on newest verified main                                                                                                     | All 934, in 16 sequential shards, one worker                                                 | Fails the extended request and raises the alert |
| `scout-design-audit-public`, `scout-design-audit-docs`, `scout-design-audit-app-1`, `scout-design-audit-app-2` | PRs that change the surface or its dependencies. Changes to the shared backend, data, design system, audit, or Playwright image select all surfaces. | Selected golden routes in Chromium desktop and mobile (`app` split across 2 parallel shards) | Blocks PR completion                            |

## Related

- [Run the Scout design audit](/how-to/run-scout-design-audit/) — commands and troubleshooting
