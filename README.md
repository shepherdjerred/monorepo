# monorepo

Personal monorepo for active projects, learning, and archived work.

## Highlights

- [homelab](packages/homelab/) — Kubernetes homelab (`torvalds`): Talos, cdk8s, OpenTofu, ArgoCD app-of-apps
- [temporal](packages/temporal/) — Temporal worker running the repo's scheduled automation: agent tasks, homelab audits, and PR-opening refresh jobs
- [scout-for-lol](packages/scout-for-lol/) — Discord bot that tracks friends' League of Legends matches and posts rich post-game reports
- [facet](packages/facet-protocol/) — the Facet task app family: shared wire protocol and design tokens, [macOS app](packages/tasknotes-macos/), [Windows app](packages/tasknotes-windows/), [sync server](packages/tasknotes-server/), and the [iOS app](packages/tasks-for-obsidian/)
- [toolkit](packages/toolkit/) — CLI developer tools (`pr`, `alerts`, `errors`, `grafana`, `discord`, …)
- [finance](packages/finance/) — personal finance ledger: balances, spending, trends, and AI-assisted transaction review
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

# Day-to-day: check the package you touched, plus only the tests that cover the change
bunx turbo run typecheck lint --filter=<pkg>

bunx lefthook run pre-commit    # staged-file checks + package typecheck/lint
bun run verify                  # exhaustive whole-repo gate — what CI runs
```

`bun run verify` is the CI entry point, not part of the everyday loop; run it
locally only to reproduce a CI failure or when changing the verification
machinery itself.

For `verify`, a change to `.mise.toml` or `mise.lock` still selects all workspaces.
Turbo hashes shared tools and new pins globally. Gradle, chezmoi and the forum's
PHP tools have separate hashes for their consumers. `scripts/ci/verify/toolchain.ts`
computes them from the current checkout and removes its temporary Turbo config
on exit. Standalone Turbo commands keep hashing the whole `.mise.toml`.
When adding a consumer, including one behind a script, declare its tool hash
in the task's `env` and update the consumer check in that script.

The three root shard checks (`prettier-root`, `line-endings-root`, and
`large-files-root`) get a semantic Git-input fingerprint from `verify.ts` before
Turbo calculates their cache keys. This preserves staged content, tracked file
membership, effective line-ending attributes and changed-file selection without
hashing checkout timestamps, refs or logs. Use `bun run verify` for cached
verification; for an uncached individual check, use `bun run <check>-root` directly. Direct Turbo
execution without the generated fingerprint fails. Do not set or reuse
`CI_ROOT_CHECK_INPUTS_SHA256` manually.

See [AGENTS.md](AGENTS.md) for always-on repository constraints and
[`packages/README.md`](packages/README.md) for the current package catalog.
