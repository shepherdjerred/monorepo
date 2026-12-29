# Repository agent guidance

This is Jerred's personal production homelab monorepo; treat it as a live system.

Every first-party hosted site, API, bot, worker, and supporting service runs
through the repo-owned homelab infrastructure and GitOps release path; external
APIs and control planes are dependencies, never deployment targets. Native apps,
browser extensions, libraries, and published packages are not hosted workloads.
Put new tooling, automation, and maintained forks in this repository, not in
standalone GitHub repositories.

## Where guidance belongs

- This file and nested `AGENTS.md` files contain always-on, non-obvious
  constraints. The nearest file wins when scopes differ. Before changing files
  under `packages/<name>`, read its `AGENTS.md` if it exists.
- `.agents/skills/` holds task procedures, and package READMEs hold package APIs.
- `packages/docs/wiki/` explains architecture and holds durable operator
  how-tos. Follow its Diátaxis rules.
- `package.json` and `packages/README.md` own the package inventory. Do not copy
  a workspace tree into agent guidance.

Do not turn plans, work logs, or rollout history into repository documents.
Track unfinished work in the Tracker `AI` team or the PR. Never create an issue
in `SJ` (human-only); update one only when the task explicitly identifies it.

When a failing tool, broken documented command, missing access, or repeated
manual step blocks you, search `AI`'s `Developer Experience` project and vote on
a match or file an issue (`tracker-work-management`). File inefficiency,
automation candidates, poor architecture, and tech debt the same way. Deliver
first; filing never blocks or widens the task. Name the issues in the report.

## Workspace and runtime

This is one Bun workspace with one root `bun.lock` and the isolated linker.
Run `bun install --frozen-lockfile` once at the root. Internal dependencies use
`workspace:*`; never use npm, Yarn, pnpm, per-package lockfiles, or copied
workspace artifacts.

After dependency or schema changes, run `mise install`, root
`bun install --frozen-lockfile`, `bunx turbo run generate`, and
`bunx lefthook install`.

Recurring and scheduled work belongs in Temporal Workflows and declarative
Schedules under `packages/temporal`, never Kubernetes CronJobs, host crontabs,
or in-process timers.

## Engineering invariants

- Let broken internal contracts fail loudly. Handle expected user and external
  boundary errors with typed, useful responses.
- Do not add fallbacks for corrupt data, unknown enums, missing assets, or
  required tools. Fix the producer or contract.
- Do not skip tests because generated output is missing; build the prerequisite.
- [Update sweeps](packages/docs/wiki/src/content/docs/how-to/track-a-version-pin-with-renovate.md#take-a-release-under-30-days-old)
  use a 30-day normal cutoff (including transitive versions and digests, and
  holding unknown dates). Sweeps may accelerate releases under 30 days old for
  applicable security fixes (preferring the minimum patched version over
  unnecessary breaking majors) or for Talos/Kubernetes when explicitly
  authorized (with the matching live cluster upgrade and TSMC empty-server
  gate), and should re-evaluate intentional holds on each sweep in case
  upstream blockers have changed. A targeted install or update may always use
  the latest version. Fix upgrades forward with migration guides and validation
  tools.
- Use one language-neutral data source and validate it in each language.
- After about two failed attempts at a workaround, reconsider the design instead
  of layering more exceptions.
- Never add a fixed soak or bake period; gate on live evidence and proceed once it
  passes. Bounded measurement windows belong in a Hub Experiment.

Every newly added or rewritten URL must return HTTP 200 before commit.

## Configuration and secrets

For first-party applications, environment variables are for credentials and
bootstrap only. Product and operational behavior uses the typed configuration
and feature-flag packages. Load the `feature-flags` skill before changing that
boundary. For a working feature, its feature flag on in the intended live Flags
deployment is part of done unless that skill's default-off exception applies.

Never print, paste, or persist secrets; use existing 1Password-backed commands.
Toolkit resolves registered credentials automatically; run it before fetching
tokens by hand. Outside toolkit, wrap homelab-vault `op run`/`op read` calls with
`scripts/onepassword/with-service-account.sh`, and start long-lived children with
`env -u OP_SERVICE_ACCOUNT_TOKEN`. `op whoami` and `cf auth list` can look
signed out while access works: probe with the exact read, and separate
authentication from authorization.

This repository is **public**: never commit personal PII, real financial/health/chat
records, or private assistant skills/prompts; tests and examples must use synthetic fixtures (`@example.com`, `555` numbers, fake IDs).

## Homelab ownership and delivery

Infrastructure source lives under `packages/homelab`. Change repo-owned IaC and
let CI and ArgoCD apply it; do not make an untracked dashboard or cluster
mutation when a declarative path exists. Load the homelab development or
operations skill before changing or operating that system.

The version catalog contains upstream and toolchain dependencies. First-party
deployment image selections, worker routing, and retained release identities
belong to Delivery PostgreSQL, never Git image defaults or commit-back queues.

Talos and Kubernetes version bumps must include the matching live cluster
upgrade. Follow `packages/homelab/AGENTS.md`; never deliver a pin-only update or
advance to another target while the previous live upgrade remains incomplete.

Separate acceptance layers (report each independently — a green PR does not
prove deployment, and ArgoCD health does not prove user flow): (1) source and
focused local checks; (2) exact-head Woodpecker CI; (3) built and published
artifacts; (4) ArgoCD reconciliation to the intended revision; (5) observed
runtime health and user-visible behavior.

Root ArgoCD releases and pruned syncs use the repository's `release-root`
workflow. Never infer prune candidates from `OutOfSync` alone or bypass its
exact-revision, lifecycle, immutable-field, and request-ownership checks.

## Development and verification

At task start and before shared CI, Delivery, host, or cluster actions, read
Tracker's Forum (`toolkit forum list --json`, `inbox`); post a `discussion` for
`m`+ effort work (`tracker-work-management`). When a shared system is red or
blocks you, run `toolkit incident check` and follow `incident-response`: take
what you caused, otherwise wait.

When changing a live system to improve an uncertain metric, run a Hub Experiment
(`experiments` skill) with a baseline taken before you deploy.

During implementation, run focused checks:

```bash
bunx turbo run typecheck lint --filter=<package>
bun --no-install --bun vitest --config ../../vitest.config.ts run <test-file> # from the package directory
bunx lefthook run pre-commit # includes jscpd (standalone: bun run jscpd)
```

Woodpecker is the CI source of truth. `toolkit ci wait <PR>` gives merge
readiness and `toolkit ci explain` blockers. Run `bun run verify` only to
reproduce CI or change verification.

On a developer machine, skip tests or run only the few that directly cover the
change. Large suites (a whole package's tests, the extended tier, browser suites,
a real Minecraft server) are left to CI and the nightly:

- Running one locally needs a really good reason: it directly exercises the
  changed behavior and nothing smaller does, such as a database migration. Run
  only that suite, and give the reason in the PR's Verification.
- "To be safe" and "the skill says so" are not reasons.
  Package docs list the commands that exist, not what to run before a PR.
- The Merge Train runs the `ci` tier, main pushes run affected browser suites, and
  the nightly on main runs the extended tier and other heavy suites.
- Run one `bun run gates` or `toolkit git-spice ... submit` at a time per machine,
  across all agents. Submit already runs the gates.

Verify claims from the live tree before reporting them. Preserve unrelated
worktree changes. Do not call an issue "pre-existing" when the task explicitly
requires complete quality. When a change alters an architecture boundary,
operator workflow, or system rationale, update the README or wiki page with it.

## Git and pull requests

Feature work uses `toolkit git-spice`; every PR, even a single one, is a git-spice
stack. Load `monorepo-delivery` before branch, stack, PR, or CI work. Never
hand-roll a rebase, use `gh pr create` or `gh stack` / `github/gh-stack`, or set
PR bases into a chain. git-spice may register its stacks with GitHub.

The primary commit includes `Why`, `What`, and `Verification` (including live
checks not run); the PR body adds `Demo` from the complete branch diff. Upload
its media with `toolkit pr asset [PR] <file|dir...> --markdown`, because GitHub
cannot reach the tailnet — `public.sjer.red` is world-readable, so upload only
synthetic/non-sensitive media and keep live personal-data demos on tailnet-only
`toolkit artifacts`. Stage explicit paths only.

Automated review covers P0-P2 correctness, architecture, process, and secret
hygiene. Resolve the provider finding before pushing its fix, so the review gate
sees both the code and the thread state.

## Task-specific guidance

Use the matching repository skill in `.agents/skills/`. Load `web-development`
before first-party frontend work. Package-local runtime skills are application
assets. Web consoles follow `packages/docs/wiki/src/content/docs/reference/console-stack.md`.

<!-- BEGIN:turborepo-agent-rules -->

# This is NOT the Turborepo you know

Turborepo configuration, task behavior, and CLI commands can vary between installed versions and may differ from your training data. Resolve the `turbo` package from this file's directory or relevant workspace; in monorepos, it may not be visible from the repository root. For example, run `node -p "require.resolve('turbo/package.json')"` from a workspace that depends on `turbo`.

Read `docs/README.md` inside that installed package first, then read the relevant pages from its `docs/` directory before changing Turborepo configuration or commands. Heed deprecation notices. These bundled docs match the installed package version and are available without network access.

This block is written and re-added by `turbo` before repository-scoped commands when an AI agent is detected. In the Turborepo source repository, its template is defined in `crates/turborepo-cli/src/cli/agent_guidance.rs`. Removing the managed block while updates are enabled means a later qualifying invocation will add it again. Set `"agentGuidance": false` in the root `turbo.json` or `turbo.jsonc` to opt out; this does not remove an existing block. Keep the block committed with your work to avoid an uncommitted change on the next agent invocation.
<!-- END:turborepo-agent-rules -->
