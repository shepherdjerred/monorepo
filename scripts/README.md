# Repository scripts

This workspace owns repository verification and CI/release automation. Run its
checks through `bunx turbo run typecheck lint --filter=@shepherdjerred/root-scripts`
from the repository root. The export map in `package.json` defines the helpers
that other workspaces can import.

The `build` task in `turbo.json` has no command or generated artifacts. It gives
Turbo a dependency hash for those exported source helpers, their declarations
and their workspace dependencies. It also covers `lib/e2e/e2e-port.ts`, which
Playwright configurations import by path. Private helpers such as the site
publisher and the CI diagnostics writer stay out of this dependency hash.
The root scripts' own tests, lint and typecheck retain their complete inputs
and dependency graph.

Before code generation, Turbo runs the uncached `ensure-prisma-engines`
task in Script Kit once. Turbo always includes the owning workspace's
manifest and Turbo configuration in a task's inputs. Keeping setup in
Script Kit lets unrelated changes to `scripts/turbo.json` reuse generated
outputs. Setup uses the same repository lock as `bun run ensure-prisma-engines`
at the root. Standalone Turbo hashes the
helper and the full `bun.lock`. The generated verification config hashes
the helper, every installed Prisma engine and its fetch module, their
resolved dependencies, and the lockfile's global resolution settings.
An unrelated package update can then reuse generated outputs. Setup runs
even on a cache hit.

Verification and browser CI use the same Turbo inputs for shared builds and
code generation. Each invocation reads the Mise configuration and lockfile,
checks which tasks use scoped tools and writes a private Turbo configuration.
Browser CI loads this helper after installing the selected workspaces. The
Playwright image remains an input to cached browser checks and to the
`sjer.red` build that renders images in a browser. Standalone Turbo commands
still hash the whole `.mise.toml` file.

## Merge Train verification

Woodpecker sets `CI_VERIFY_FAIL_FAST=1` for every Merge Train, including
one-PR trains. On trains, `bun run verify` checks site analytics, undeclared
readers and Dockerfile workspace copies before Turbo and stops at the first
failure. The analytics check reads the registry and site sources, the reader
check uses its own dry run and the Dockerfile check follows imports from
source. Each runs once. Other runs keep all three checks after
Turbo and collect failures across tasks. The unhashed reads check always
follows a successful graph run so it can use that run’s summary.

The `train-gates` step always runs `bun run shfmt` so it can identify which
pull request broke shell or fish formatting.

Both submit and `train-gates` run `bun run check-script-migrations`. When
you add, rename or remove a retained shell script, update its entry in
`scripts/script-migrations.json` in the same change. The check reports
unlisted scripts and entries whose files have disappeared.

## Gates before push

`bun run gates` runs the cheap repository gates that would otherwise first fail
inside a Merge Train, plus lint for the changed packages. It judges the working
tree (or `-- --ref <ref>`) merged with `origin/main`, in a checkout it keeps
under `~/.cache/monorepo-gates/`, one per source worktree. A checkout whose
worktree is gone is removed on the next run. A gate that also fails on
`origin/main` does not block. `lib/gates/definitions.ts` lists the gates.

On Linux and macOS, submit also runs `//#script-coverage` when either
change could bring new code into the coverage report.

- A covered test changes and a script adds a relative import of a module
  whose test is listed in `checks/script-coverage/uncovered-tests.txt`.
- In a direct workspace dependency of `scripts`, an existing TypeScript file
  at the top of `src/` imports a new sibling through `./` or `#src/`.

Each import scan checks up to 64 files and 4,096 changed lines. Verify
still runs the full check. Add tests for the newly measured code and
rerun `bunx turbo run script-coverage --filter=//`.

Submit and `train-gates` check tool versions and locked artifacts before
full verification. For a missing platform, run `bun run mise-lock-sync` and
use the reported `mise lock` command to regenerate `mise.lock`. For a version
mismatch, `bun run toolchain-version-sync` identifies the files to align.

Both submit and `train-gates` run `bun run check-analytics-sites` and
`bun run compliance-check` so the train can identify the member that
introduced an analytics or package policy failure. For packages
that split lint by language and have no `lint` script, changes to TypeScript
or package configuration select `lint:ts` without starting a JVM build.

Submit checks each changed, tracked Prisma schema outside `sandbox/` with the
owning package's Prisma CLI. It runs `prisma format --check` and
`prisma validate` and compares failures with the same schema on main.
Run `prisma format` in that package to fix formatting. CI still checks all
schemas with `bun run check-prisma-schemas`.

How to write a PostgreSQL migration depends on what applies it in production:

- **`@shepherdjerred/prisma-migrator`**, if the package depends on it in its
  `package.json`. It also applies `incidents` and `security`, through
  `alert-dashboard`.
- **The Prisma CLI** (`prisma migrate deploy`) for Scout and Support.

The `migrate:deploy` package script always uses the Prisma CLI, so it does not
tell you which one production uses.

**With the Prisma CLI**, a migration does not run in a transaction. Without one,
`SET LOCAL lock_timeout` does nothing and a failure leaves the earlier
statements applied. Open a transaction in each new migration:

```sql
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
-- the changes
COMMIT;
```

`check-prisma-schemas` accepts exactly this form: a plain `BEGIN;` before every
other statement, a plain `COMMIT;` after them, and no other transaction command.
The other rules still apply inside it. `CREATE INDEX CONCURRENTLY` cannot run in
a transaction, so give it a migration of its own without one.

If a migration in this form fails, nothing of it stays applied, but the CLI only
reports "current transaction is aborted". The real error is in the PostgreSQL
log.

**With prisma-migrator**, each migration already runs in a transaction, so
`SET LOCAL` works and a failure leaves nothing applied. `BEGIN` and `COMMIT` are
not needed. The error it reports is the real one.

`CREATE INDEX CONCURRENTLY` always fails with prisma-migrator, even in a
migration of its own: "cannot run inside a transaction block". Nothing catches
this before the deploy: `check-prisma-schemas` has no rule for it, and
`migrate:deploy` and the integration tests use the Prisma CLI, where it works.

**With either**, never edit a migration that has been applied; its checksum
would change. After a failed migration, later deploys stop until you run
`prisma migrate resolve --rolled-back <migration>`.

On Linux and macOS, changes to shell or fish files also run `bun run shfmt`.
This includes extensionless scripts identified by their shebang. Windows
leaves this check to the train because Mise has no pinned fish for Windows.

Submit and `train-gates` run ShellCheck on changed `*.sh` files and agent
wrappers, and Hadolint on changed Dockerfiles and their variants. They compare
diagnostics by file so a warning on main cannot hide an error in another file.
When only those checks fail, the train tests groups of PRs without installing
dependencies again. Full CI still scans the repository, including scripts
found by shebang. Changes to the CDK8s Turbo graph or a workspace’s `ci-tests.json` also run
`scripts/ci/ci-reporting.test.ts` to verify the test groups and their dependencies.
Verify selects the root scripts workspace on test manifest changes, including
changes outside the normal dependency graph.

Changes to the root or a workspace’s `package.json`, `turbo.json` or
`turbo.jsonc`, the reader map or the known reads list run
`bun run check-undeclared-readers` once in that checkout. Adding a workspace
dependency can make an exception in the known reads list obsolete. The
check also catches tasks that would miss a change to one of their inputs.
Only a failing check runs again on main. On a multi-PR train, `train-gates`
selects the same check once from the combined changes. If the audit reports
undeclared reads or stale exceptions, the worker checks the same inputs on
main and on groups of PRs to identify the change. A missing tool or broken
inventory stops the check without attributing the failure to a PR.

When a test adds a path to data in another workspace, submit and
`train-gates` run `bun run check-undeclared-readers --check-test-inputs`.
It uses the same Turbo inventory to check that the CI test or one of its
dependencies hashes the file. A failure names the task, test and input.
Check the task’s `inputs` in the owning package’s `turbo.json` and run
`bun run check-unhashed-reads` to confirm the fix. This early check compares
committed test files on the exact branch or train with their base. It
covers direct paths in up to 96 changed tests and 3 MiB of source across
both revisions. Verify still audits the completed run, including indirect
imports and larger changes.

Changes to a root or workspace package, CI test manifest or Turbo JSON
configuration run the Verify toolchain test at submit time. This catches a
new command using a scoped tool before CI can reuse a result with a missing
input. The train runs the same test for root package and Turbo changes.
Both paths also cover the Mise configuration, its lockfile and the toolchain
implementation.

Changes to a published npm manifest, the release policy or
`release-please-config.json` also run
`lib/gates/release-metadata.test.ts` at submit time and on multi-PR trains.
It checks every key in the published manifests against the same classifier
that Release Please uses on main. If a new key fails, classify it in
`lib/npm-release-eligibility.ts` and test its effect on consumers.

When a submission adds and registers a package manifest, Knip checks unused
files, dependencies, dev dependencies and package subpaths in the new
workspaces together on the submitting machine. Nested fixture manifests do
not trigger this check.

When an existing workspace adds a dependency or dev dependency, the submit
gate looks for its name outside the manifest in that committed workspace.
If no reference remains, Knip checks the selected workspaces together. Only a
newly added name that Knip reports unused in that same manifest can block a
push. The gate compares the finding with main. Changes to more than eight
manifests, over 256 KiB of manifest data or more than 12 new names stay with
full CI.

For small TypeScript changes, removing a relative import can leave a file
unused even when the file itself stays unchanged. If no reference to its
filename remains in the workspace, the submitting machine runs Knip on that
workspace. Only an unused file finding for the same path can block the push.
The gate compares each finding with main. Large changes and ambiguous
references go straight to full CI, which still runs the repository Knip check
with configuration hints treated as errors.

`bun run check-cargo-path-locks` checks the lockfiles of workspaces that
consume a local crate. For example, enabling a new dependency in a shared
feature can require updates in several workspaces even when the crate's own
lockfile is current. The check reads tracked manifests and lockfiles offline.
It runs before push, in `train-gates` for attribution, and in verification.
Cargo still validates the full resolution with `--locked` during the build.

`bun run check-patched-deps` checks that the root patches cover every
resolved version of a patched dependency. Submission and `train-gates` use
the same cached check as verification. A new workspace can bring back an
unpatched version even when the frozen install succeeds.

`bun run check-image-workspace-copies` follows imports from each application
image's build and runtime entrypoints, including imports through other
workspaces. When a dependency is missing, the report names its Dockerfile
stage and the importing source file. Each build entrypoint needs an install
with workspace filters before it runs. The check follows parent stages and
recognizes shell assignments before `bun install`. Copying a full production
install from `prod-deps` supplies only production dependencies.

A stage running `prisma generate` for
a workspace that extends `tsconfig.base.json` needs the root config before
generation. A copy in an unrelated build stage does not supply it.
For `bun build --aot`, copy the source of each directly imported workspace
type before the build command. Bun resolves those imports in the files it
compiles, even when the runtime bundle drops them. If the contract imports
a type from a relative path, copy that file too. The check follows one
relative type import from the contract. For example, the Temporal worker
needs both the Flags contract and its router type.
If an app imports a workspace whose `types` export points into `dist/`,
build that workspace first with `cd packages/<name> && bun run build` in
the same stage or a parent. For example, Orange builds `llm-models`
before compiling its server. Copying the sources alone leaves out the
declarations because the build context excludes `dist/`.
Submission and `train-gates` run the same check so the train can test which
member introduced the missing copy.

When a label changes, submit can point to Playwright tests that still click
or check a role by the old text. Review the reported `file:line` locations
and run the affected cases on the owning machine. Another module can supply
the same label, so this warning leaves the gate result unchanged.

The advisory compares literal text in edited TypeScript sources under
`src/` with direct actions in `e2e/**/*.spec.ts` on the merged tree.
It skips dynamic selectors, assertions and helpers. It inspects at most
two browser workspaces, 64 source paths and 3 MiB of blobs per workspace.
It never starts a browser. Main still runs the affected suites.

For Artifacts, submit also runs seven desktop Playwright cases on the
owning machine when a change touches `src/client/app.tsx`, production
TypeScript in `src/client/pages/` or `src/client/shell/`, or one of the four
specs that cover these keyboard interactions. The cases check navigation
focus, tab order, board options, review shortcuts and the shortcut sheet.
Reproduce them with
`bunx turbo run test:e2e:keyboard --filter=@shepherdjerred/artifacts`.
Main still requires the full affected browser suite.

For Delivery, submit checks six filter interactions in desktop Chromium.
It selects them for production TypeScript in `src/client/routes/`, the five
specs that cover these flows, their shared browser harness, and shared
FilterBar and Combobox components in Console UI. To reproduce the check, run
`bunx turbo run test:e2e:filters --filter=@shepherdjerred/delivery`.
One local worker uses the release harness with disposable PostgreSQL.
Main still runs the full affected suites.

`update-ci-image-pin.test.ts` checks that every exact Playwright client pin
matches the image version and is registered for promotion. It runs when the
root or a registered workspace's `package.json` changes, and when the image
version, promotion targets or test itself change.

Changes to a Dockerfile, the image selector, its target registry or the Bake
configuration run both `select-image-targets` test files at submit time.
These check which images a change selects and whether each image covers the
files its Dockerfile copies.

Editing a package Dockerfile also checks the Renovate version hints and runs
`application-image-inputs.test.ts`. The latter checks the image smoke stages
against the smoke commands, including which images need temporary PostgreSQL.
The same test runs for changes to those commands, the shared smoke Dockerfile
or the Bake configuration. CI image Dockerfiles also trigger the pin check.

Several live regression tests remove a required copy from an actual
Dockerfile and check the resulting diagnostic. When changing a Dockerfile
used by those tests, submission and train verification also run
`dockerfile-workspace-closure.test.ts`. Keep the fixture paths in
`COPY_TEST` in sync with the test cases.

Changes to the in-image smoke command table or its registration reader run
`service-registration.test.ts`. When you change how a command is declared,
check that the reader still finds it in the table.

Changes to Temporal schedule sources run `schedule-timeouts.test.ts`. When
adding a workflow to the registry, record its longest total sleep or list it
among the workflows without long sleeps. This check imports the schedule
definitions without loading the worker or generated clients.

Changes to the Media client, public assets, HTML, build configuration or CSS
check run the Media build on submit. It checks the emitted stylesheet without
starting a browser. Verify runs the same build on the combined change.

Changes to Hub's client, module or style sources, its root HTML or its
conformance allowlist run `src/client/conformance.test.ts`. The test checks
all three source directories together, including CSS in feature modules.

Hub Home, its shell, periodic table, cards, shared layout styles and
the Home browser harness also select four local Chromium cases. They
check accessibility, page height at desktop and phone widths and the
placement of Areas on the first screen. To reproduce them, run
`bunx turbo run test:e2e:home --filter=@shepherdjerred/alert-dashboard`.

Flags client TypeScript or CSS, the Review browser file and the browser
configuration select the seven Review cases. Run
`bunx turbo run test:browser:review --filter=@shepherdjerred/flags`
to check the count, responsive layout, links and filters.

Mail client TypeScript, the router browser test and the browser configuration
select the five outbox paging cases. Run
`bunx turbo run test:browser:outbox --filter=@shepherdjerred/mail`
to check navigation, filters and full pages. These browser checks use local
fixtures. Main keeps its full affected suites.

Changes to the AI architecture check, its tests or its provider wiring and
endpoint lists select `scripts/checks/check-ai-architecture.test.ts` at
submission and in the train. The cases exercise both required restrictions
and permitted provider integrations.

Changes to `packages/feature-flags/src/deployments.ts` run two tests.
`deployments.test.ts` checks the deployment count, ID order, unique selectors
and catalog stages. The CDK8s test `feature-flag-environments.test.ts` checks
that chart consumers select the expected deployments. Editing either test
alone runs just that test.

Changes to the managed flag inventory, its reader, retired declarations,
generated keys or key generator run `managed-flag-inventory.test.ts`. When
adding a namespace, update the expected names and generated keys together.

In Storm Stats, edits to the server schema, batch ingestion or connection
reports run `new-player-journey.test.ts`. It ingests events into a fresh
SQLite database. In Herdr, edits to `my-spaces/main.js` or `my-spaces/git.js`
run `herdr-exhausted.test.ts`. Git versions differ in how they report a
missing upstream, so a multi-PR train repeats this check with its own Git.

Changes to the version catalog, `renovate.json` or the Renovate pin tests
check that the update rules still match the catalog and that exceptions for
unmanaged versions are explicit. These tests share the image tests' runner
when a change affects both.

When a CDK8s resource entrypoint (`src/resources/<name>/index.ts`) changes,
the gate runs its registered chart test in the same CDK8s process. Add the
chart name or `<name>/index` to `RESOURCE_CHARTS` in
`scripts/lib/gates/definitions.ts` to pair the entrypoint with the
corresponding test under `src/cdk8s-charts`.

The same run checks rendered workload and Argo snapshots for Tracker,
Alert Dashboard and Sonarr when their fixtures or selected CDK8s inputs
change. Keep `RENDERED_INPUTS` in `scripts/lib/gates/definitions.ts`
in sync with the charts and shared constructs those snapshots cover.

Changes to CDK8s chart setup, Argo applications, the cluster baseline,
catalog sources or v2 registrations run the cluster and catalog inventory
tests in the integrated checkout. They compare the rendered resources
and Delivery revisions with their committed inventories.

Monitoring resource definitions and the Prometheus rule registry also run
`cluster-baseline.test.ts`. When adding or renaming a PrometheusRule, update
its entry in the cluster observability inventory in the same change.

When `toolkit service activate` writes an ordinary Delivery registration's
`environment.json`, the same CDK8s run checks the rendered platform model,
fleet policies and PVC backups. Fix missing tailnet declarations, network
access or backup coverage in the activation change.

Changing a committed OpenTofu stack (`packages/homelab/src/tofu/<stack>/main.tf.json`)
also checks the platform model against the rendered charts. This reads the
committed JSON without generating provider bindings or running OpenTofu.

Edits to Home Assistant workflow sources, monitoring rules or
`config/homeassistant/configuration.yaml` run the Home Assistant rules test.
Add new workflow entities to the monitoring registry in the same change.
The CI resources group reads the top-level workflow sources even when the
change touches only Temporal.

Changes to `services.json` in ops-model, the image registry or
`scripts/checks/service-registration-exemptions.json` run both image ownership
tests in ops-model. When an image gains a service owner, remove its pending
registration exemption in the same change. The Delivery view test also reads
`catalog-document.json` and runs when that document changes.

The Delivery workflow worker and its control plane chart select the ordinary
registration test. It checks the rendered worker environment. Changes to the
Scout backend's package, CI test groups or Turbo configuration check that
the groups cover the right tests and exclude the right files from the cache.
Each test also runs when its own file changes.

The submitting machine selects each group from the proposed changes. On a
multi-PR train, `train-gates` makes the same selection once from the combined
diff against the pinned base. It rechecks each failing test file on that base
and on subsets of the train, even if a smaller diff would no longer select it.
This lets Hub name the PR that introduced a failure. A failure on the base
alone or an incomplete test report cannot identify a PR. Every train still
runs full verification.

The local pre-commit guidance check inspects staged guidance files and adapters.
It skips commits that stage no guidance changes, and compares `~/AGENTS.md` only
when `packages/dotfiles/AGENTS.md` itself is staged. Run
`bun run check-agent-guidance` explicitly to validate the full worktree and its
personal guidance against the live home file. Resolve any drift in the intended
direction; the check never changes home-directory instructions.

The submit and train checks in `lib/gates/` run as part of root validation.
Changing them leaves the library hash used by other workspaces intact.
When adding an export or a local import from an exported helper, keep that
source in the `build.inputs` patterns. An imported workspace package also needs
its build dependency in `build.dependsOn`. The export-closure and real Turbo
cache regressions in `ci/root-library-inputs.test.ts` enforce this contract.

## Affected browser tests

`bun run e2e:affected` compares commits on the local machine. On main, the
browser runner can use the same selection rules when it verifies a newer
successful browser base. A lockfile edit can follow a single changed workspace
manifest when every changed resolution belongs only to that workspace on both
commits. Its browser consumers and the services they start stay in scope.
The runner also recognizes isolated changes to the root jscpd and Windows
metrics checks when both the command and Turbo task can be verified.

Shared resolutions, unknown settings and missing Git objects keep the full
browser run. The original release comparison still requires its tested site
bundles. Use `bun run e2e:affected -- --all` to run every target locally.

## Windows desktop verification

The duplicate-code gate compares the detector's file order with Unix path
order on Windows. When a separator changes the order, the gate scans the
same files through temporary hard links on the checkout volume. It checks
both file lists and restores the repository paths before evaluating each
pair's clone and token limits. A change in which pair owns a shared block
can otherwise cause a baseline update on one platform to fail on the other.

Run `bun scripts/lib/preflight/desktop-preflight.ts` before installing the full
toolchain. It reports Mise lockfile compatibility, GitHub download credential
readiness, and Docker transport. Supply `GITHUB_DOWNLOAD_TOKEN` through the
configured credential manager. The command prints statuses and exits with code
1 when a check needs attention.

If Docker is unavailable inside WSL, run
`bun run e2e:affected -- --linux --base <ref>` from native Windows PowerShell
with Docker Desktop. Use the same checked-out commit and base ref.
