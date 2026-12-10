---
title: Run the Scout design audit
description: Run the deterministic Scout browser audit locally or reproduce its scheduled CI check.
sidebar:
  order: 14
---

Run the Scout design audit with local servers and its deterministic database
fixture; CI uses the same boot path for repeatable browser checks.

The complete flag, port, and path reference is in [Scout design-audit
reference](/reference/scout-design-audit/).

## 1. Run the complete local audit

From the repository root, run the full nightly matrix:

```bash
ASTRO_DEV_BACKGROUND=0 CI=true TZ=UTC \
SCOUT_DESIGN_AUDIT_MODE=nightly \
SCOUT_DESIGN_AUDIT_START_LOCAL_SERVERS=true \
bun --no-install run --cwd packages/scout-for-lol/packages/design-audit test:e2e
```

The exact route, theme, viewport, and browser counts are in the
[design-audit reference](/reference/scout-design-audit/).

## 2. Reproduce the scheduled CI boundary

Use the pinned Playwright image to check the same goldens as CI. Match the
surface selection and shard count for the
[workflow you are reproducing](/reference/scout-design-audit/#ci-lanes).
For example, run the docs check from the repository root:

```bash
CI=true TZ=UTC SCOUT_DESIGN_AUDIT_SURFACES=docs SCOUT_DESIGN_AUDIT_GOLDEN_ONLY=true \
SCOUT_DESIGN_AUDIT_PROJECTS=chromium-desktop,chromium-mobile \
SCOUT_DESIGN_AUDIT_SHARD_COUNT=1 \
bun --no-install run --cwd packages/scout-for-lol/packages/design-audit test:e2e:ci
```

Golden screenshots are per platform pixel output, so check and regenerate them
in the pinned image (`linux/amd64`, emulated on Apple silicon) rather than on a
host browser.

Set `SCOUT_DESIGN_AUDIT_START_LOCAL_SERVERS=true` to use the deterministic local
fixture. External audit URLs are only needed when that flag is omitted.

## 3. Know what local boot does

The Playwright configuration starts the services and uses the endpoints listed
in the [Scout design-audit reference](/reference/scout-design-audit/).

The local boot path runs Prisma migrations and generation, then seeds the
worktree and backend port's dedicated fixture storage through
`packages/scout-for-lol/packages/backend/scripts/seed-design-audit.ts`. It
disables background jobs and the Discord gateway, so the audit needs no Discord
or production API credentials. The boot implementation is
`packages/scout-for-lol/scripts/dev/dev-web.ts`, and the browser projects are
defined in `packages/scout-for-lol/packages/design-audit/playwright.config.ts`.

## 4. Update snapshots deliberately

Run the pinned Linux image from a clean checkout with Docker running. Select
the surface and Chromium project affected by your change:

```bash
SCOUT_DESIGN_AUDIT_SURFACES=app \
SCOUT_DESIGN_AUDIT_PROJECTS=chromium-mobile \
bun run e2e:affected -- --scout-goldens
```

Omit the selections to cover all Scout goldens. The runner boots the same
fixtures as CI and copies the changed screenshot PNGs back after success.
Review the changed files before committing them.

## 5. Narrow a failing check

Use Playwright's project and grep filters to reproduce one route or viewport:

```bash
ASTRO_DEV_BACKGROUND=0 CI=true TZ=UTC \
SCOUT_DESIGN_AUDIT_MODE=nightly \
SCOUT_DESIGN_AUDIT_START_LOCAL_SERVERS=true \
bun --no-install run --cwd packages/scout-for-lol/packages/design-audit \
  test:e2e -- --project=chromium-mobile --grep 'app/report-new.*classic-light' \
  --workers=1
```

Keep the audit running against the local boot path while debugging. It is the
same fixture and service boundary that CI exercises.

## Related

- [Why the CI pipeline has so many steps](/explanation/ci-pipeline-shape/)
