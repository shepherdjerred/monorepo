---
name: scout-development
description: Develop, test, or operate Scout for League of Legends across its web apps, Discord bot, report lake, Dares, custom games, analytics, and Temporal workflows. Use for work under packages/scout-for-lol.
---

# Scout development

Read `packages/scout-for-lol/AGENTS.md` and the closest package README before
editing. The public marketing site, docs, management app, Discord bot, report
renderer, report lake, and Scout Temporal workers share one domain but have
separate runtime boundaries.

Preserve these contracts:

- `/scout ask` fronts the persisted Explore system; it is not a second query
  implementation.
- ScoutQL is compiled and validated before DuckDB execution. Guild/global scope,
  identity, deterministic ordering, and participant limits are explicit.
- Dares owns challenge management. Explore owns conversational authoring.
  Dares are v3 SQL contracts only; `compilerVersion` is stored metadata.
- Tournament custom games and ordinary Riot match ingestion remain distinct
  provenance paths.
- Discord inputs are user boundaries: answer expected mistakes clearly. Internal
  broken contracts and malformed persisted data fail loudly.
- User-visible report and message budgets are product contracts, not formatting
  suggestions.

Use the repository's local fixtures, session bootstrap, and shared report-lake
seed rather than requiring a real Discord login for routine tests. Do not alter
committed showcase or availability artifacts manually when a bot-owned refresh
workflow is their source.

## Run the UI locally

```bash
bun run --filter='./packages/scout-for-lol' dev:seed   # once: build the machine-wide lake seed
bun run --filter='./packages/scout-for-lol' dev:web    # backend :3000, SPA http://localhost:5180
bun run --filter='./packages/scout-for-lol' dev:login  # prints a signed session URL
```

- `dev:web` runs under `op run --env-file=dev-web.env.tpl` through
  `scripts/onepassword/with-service-account.sh` (no 1Password desktop
  approval), ensures the local
  dev Postgres, applies migrations, and serves the SPA. It defaults to
  `SCOUT_DEV_AUTH_MODE=dev-login`, so no real Discord login is needed; open the
  `dev:login` URL with `toolkit browser`. `dev:login -- --persona
  riot-linked|nothing-linked|no-discord` signs in as someone who shares no
  server.
- It copies the machine-wide lake seed in automatically. `dev:seed` only builds
  or refreshes that seed, and Explore reads the lake rather than the database.
- The default boot leaves the BETA Discord gateway alone and runs the
  application role: web surface, interactive and lake workers, report lake.
  `--discord-gateway` opts into owning that gateway, which disconnects the
  deployed beta bot for the duration — one owner per token — and is what
  guild-picker and channel-picker flows need. A secondary copy only needs
  distinct `--backend-port` and `--web-port`.
  (`packages/scout-for-lol/scripts/dev/dev-web.ts`.)
- Concurrent worktrees must isolate ports instead of sharing `:3000`/`:5180`
  (or `:4321` on Astro sites): pass distinct `--backend-port`/`--web-port` (or
  `SCOUT_DEV_*_PORT` overrides) rather than killing an existing holder. For
  one-shot captures, `toolkit screenshot scout-app /app/` allocates isolated
  free ports automatically.
- For visual inspection with no 1Password session and no Discord login, boot
  the design-audit way instead, against a separate `.design-audit-report-lake`:
  `SCOUT_DESIGN_AUDIT_LOCAL_BOOT=true bun run --filter='./packages/scout-for-lol' dev:design-audit`.
  Without the filter the root package has no such script and the boot fails.
  The env var is what lets the backend skip the real secrets; `dev:design-audit`
  alone still demands them.
- The design audit (`packages/design-audit`: axe, contrast, 24px targets,
  goldens) gates CI. A PR touching a surface runs that surface's golden routes
  (`scout-design-audit-<surface>`), and the nightly extended request runs all
  934 cases. Reproduce or refresh goldens in the pinned `ci-playwright` image
  (`linux/amd64`); a host browser's pixels differ. CI never updates goldens.

Six Scout workspaces have a bare `dev` script, so pick deliberately: `app` is
the SPA behind `dev:web`, `frontend` and `docs-site` are Astro, and
`design-system` serves its Storybook catalog on port 6006.

Verify UI changes in the browser rather than from source, and keep the
screenshot or recording in an isolated per-agent temp directory (never share
fixed `/tmp/*` or root scratchpad paths across parallel subagents; create
your own session and revoke it when driving `toolkit browser` directly):

```bash
SCRATCH="$(mktemp -d "${TMPDIR:-/tmp}/scout-XXXXXX")"
toolkit screenshot scout-app /app/ --out "$SCRATCH/scout-app.png"
# Or against your own isolated dev:web port in a session of your own:
SES="$(toolkit browser session create --json | jq -r .id)"
TAB="$(toolkit browser open "http://localhost:${WEB_PORT}/app/" --session "$SES" --json | jq -r .id)"
toolkit browser screenshot --tab "$TAB" -o "$SCRATCH/scout-app.png"
toolkit browser session revoke "$SES"
```

Run focused tasks for only the affected Scout workspaces, then the relevant
integration or visual flow. A successful source test does not prove the beta
deployment; verify the desired revision, logs, and user path separately.
