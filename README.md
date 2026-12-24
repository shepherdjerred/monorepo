# monorepo

Personal monorepo for active projects, learning, and archived work.

## Highlights

- [homelab](packages/homelab/) — Kubernetes homelab (`torvalds`): Talos, cdk8s, OpenTofu, ArgoCD app-of-apps
- [temporal](packages/temporal/) — Temporal worker running the repo's scheduled automation: agent tasks, homelab audits, and PR-opening refresh jobs
- [scout-for-lol](packages/scout-for-lol/) — Discord bot that tracks friends' League of Legends matches and posts rich post-game reports
- [facet](packages/facet-protocol/) — the Facet task app family: shared wire protocol and design tokens, [macOS app](packages/tasknotes-macos/), [Windows app](packages/tasknotes-windows/), [sync server](packages/tasknotes-server/), and the [iOS app](packages/tasks-for-obsidian/)
- [toolkit](packages/toolkit/) — CLI developer tools (`pr`, `alerts`, `bugsink`, `grafana`, `discord`, …)
- [monarch](packages/monarch/) — AI transaction categorization pipeline for Monarch Money
- [sjer.red](packages/sjer.red/) — personal website (Astro)
- [astro-opengraph-images](packages/astro-opengraph-images/) and [webring](packages/webring/) — published npm packages

See [packages/README.md](packages/README.md) for the complete package list.

## Other Directories

| Directory                              | Description                                           |
| -------------------------------------- | ----------------------------------------------------- |
| [sandbox/poc/](sandbox/poc/)           | Proof-of-concept experiments                          |
| [sandbox/practice/](sandbox/practice/) | Learning projects - books, courses, coding challenges |
| [sandbox/archive/](sandbox/archive/)   | Archived projects - completed or superseded           |

## Development

```bash
mise install                    # install pinned toolchain (bun, node, tofu, …)
mise lock --platform linux-x64,macos-arm64  # after editing .mise.toml; CI installs --locked
bun install --frozen-lockfile   # one workspace-wide install
bunx turbo run generate         # codegen: Prisma clients, etc.
bunx lefthook install           # arm git hooks

# Day-to-day: run only the tasks for the package you touched
bunx turbo run typecheck test lint --filter=<pkg>

bunx lefthook run pre-commit    # staged-file checks + package typecheck/lint
bun run verify                  # exhaustive whole-repo gate — what CI runs
```

`bun run verify` is the CI entry point, not part of the everyday loop; run it
locally only to reproduce a CI failure or when changing the verification
machinery itself.

The three root shard checks (`prettier-root`, `line-endings-root`, and
`large-files-root`) get a semantic Git-input fingerprint from `verify.ts` before
Turbo calculates their cache keys. This preserves staged content, tracked file
membership, effective line-ending attributes and changed-file selection without
hashing checkout timestamps, refs or logs. Use `bun run verify` for cached
verification; for an uncached individual check, use `bun run <check>-root` directly. Direct Turbo
execution without the generated fingerprint fails. Do not set or reuse
`CI_ROOT_CHECK_INPUTS_SHA256` manually.

## Software updates

Wait **30 full days after publication** before adopting any upstream software release.
This gives maintainers and users time to detect compromised releases.
Apply the same rule to manual changes and automation, including new dependencies,
transitive upgrades, tools, plugins, actions, charts, images and Git revisions.

Check the upstream publication time of each exact version or artifact in the
diff. A rebuilt image has its own publication date even if the tag stayed the
same. For a group, use the newest member's date or split out the older updates.
If the date is missing, hold the update until you can verify it from an
authoritative source. Record that evidence in the PR for manual updates.
Ship first-party changes as soon as they pass normal verification. Check any
new upstream software they introduce separately. For example, The Storm's own
plugin can ship immediately. The `the-storm/paper` dashboard entry tracks
PaperMC's server, so use the publication time of the exact Paper build.

For tools in [`.mise.toml`](.mise.toml), `bun run check-tool-pin-age` enforces
the limit in CI. It compares the release and adoption dates recorded in
[`config/tool-pin-ages.json`](config/tool-pin-ages.json) and reads no network.
After changing a tool version, run `bun run check-tool-pin-age --update` to look
up and record its dates. A missing date fails. The check does not cover the
version catalog, or an artifact rebuilt under an unchanged version, such as the
Python builds in `mise.lock`; check those by hand.

[Bun](bunfig.toml) applies the limit to new resolutions and preserves existing
lockfile entries. [Renovate](renovate.json) requires release timestamps.
When a feed omits them, verify the artifact manually before updating it.

The only exception is an **exceptionally critical security fix** where waiting
poses a greater risk than adopting the new release. Document the advisory,
our exposure, why the fix cannot wait, and the exact artifacts in the PR.
Limit the exception to that fix and keep normal review and verification.
Do not create a standing exemption for a package or an entire class of updates.
For a tool in `.mise.toml`, also add this to its record in
`config/tool-pin-ages.json`:

```json
"exception": {
  "kind": "critical-security-fix",
  "advisory": "CVE-2026-12345",
  "reason": "Our exposure, and why the fix cannot wait 30 days."
}
```

Entries of kind `starting-list` were already too young when the check was added.
No new ones are accepted. Once such a release is 30 days old,
`bun run check-tool-pin-age --update` removes its entry.

### Temporary overrides

Root dependency overrides include temporary security fixes for upstream exact
pins: Prisma 7's `deepmerge-ts` (CVE-2026-40345) and `mysql2`
(GHSA-3f6p-5ww8-9rcr), and Mermaid's Chevrotain dependency on `lodash-es`
(CVE-2026-4800). Remove each override once its upstream dependency resolves a
patched version without it. The deepmerge 8 migration changes recursive Map
merging; repository Prisma configurations use ordinary objects and are verified
through config loading, schema validation, and client generation.

See [AGENTS.md](AGENTS.md) for always-on repository constraints and
[`packages/README.md`](packages/README.md) for the current package catalog.
