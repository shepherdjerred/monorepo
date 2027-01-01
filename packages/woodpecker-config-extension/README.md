# woodpecker-config-extension

Generates this repository's CI pipeline for each Woodpecker build.

Woodpecker calls a [configuration extension](https://woodpecker-ci.org/docs/usage/extensions/configuration-extension)
instead of reading committed workflow YAML. It posts the repository, the
pipeline, and the list of changed files; this service replies with the
workflows that build should run. Lane selection happens here rather than in
a bootstrap pod, so no step has to start before the graph is known.

## PMS component runner

The [PMS runner contributor reference](reproduction/pms-runner/README.md)
documents exact-source component reproduction and UID-scoped cleanup. Local
`test` and the CI manifest both include its fake-client Go race tests; those
tests do not launch Kubernetes workloads.

## Why the pipeline is data, not YAML

`src/pipeline/model.ts` describes a step: its key, dependencies, changed-path
guard, resource tier, and the exact credential grants it receives. Selection
(`select.ts`) decides which steps run; emission (`emit.ts`) decides what
Woodpecker is told to do. Keeping those separate is what lets the selector
guarantee a dependency-closed set, which the emitter then relies on.

## Things that are load-bearing

- **Signature verification is not optional.** The response body becomes an
  executed pipeline. Requests are verified as RFC 9421 ed25519 signatures, and
  the `Content-Digest` header is recomputed against the body — the signature
  covers that header, not the body, so without the recomputation a captured
  header set could be replayed against a substituted body.
- **Selection must be dependency-closed.** Emitted workflows carry
  `depends_on` and deliberately no `when` clause. A dependency that was
  filtered out would leave its dependent permanently unrunnable — a lane that
  silently never runs rather than one that fails.
- **An empty changed-file list runs everything.** A release lane that quietly
  does nothing and reports success is worse than one that runs redundantly.
- **CI images are resolved per commit.** The digests are committed and rotated
  by the image lane, so baking them into this service would pin every build to
  whatever was current at deploy time.

## Browser verification

On main, the checked-out runner splits the selected browser projects across
three workflows. `playwright-apps-e2e` runs Artifacts, Tracker and the
console audit. The audit uses the same built Tracker and Artifacts clients
as their browser suites when they run together.
`playwright-media-e2e` runs Media, TaskNotes (`tasknotes-web`) and Delivery.
This lets Delivery run alongside Media while the primary workflow checks
the other consoles. `playwright-e2e` runs the remaining selected
projects and produces the tested site bundles. The workflows
have independent 30-minute limits and must succeed before Sites can publish and
Delivery can register the release. Each has its own diagnostic artifact.

When both Tracker and Artifacts are selected, the Apps workflow gives Turbo
two slots in the same pod, including when the console audit also runs.
The audit starts separate fixture servers and writes its own browser report.

The Media workflow gives Turbo two slots when at least two of its three
projects run. Their fixture servers use separate ports and report directories.
Media runs three Playwright workers and TaskNotes runs one. Delivery runs two
single-worker harnesses and writes separate Playwright and Vitest browser
reports. A single project and unpartitioned browser image promotion checks
use one Turbo slot.

For a default-branch push, the extension checks up to five recent pushes for
one where all three browser workflows and their commands succeeded together.
Its release may still be running. The runner accepts that commit as
`CI_BROWSER_BASE` only between the last green release and the checked-out
push, with both ancestry links verified locally. Without that proof it uses
the normal release comparison. Changes to the browser image, selector, or
shared inputs since the browser base still select all suites.

If publication fails after the browser checks pass, both Woodpecker's list
and detail must report failure and the Verify workflow and command must also
have succeeded. The next push can then use that commit for browser selection
only. The release stays blocked, and artifacts still require a successful
producer pipeline. Canceled pushes remain ineligible for a fresh lookup.

Woodpecker can request configuration twice for one push. In between, cleanup
can cancel an older push that finished its browser checks and is waiting to
publish images. For 20 seconds from the first lookup, the same extension
process can use the browser result it already verified for that repository,
branch, pipeline number, commit and creation time. It retains up to 16
pushes. A missing result or lookup error leaves no entry. Each request still
requires a trusted push, and a fresh lookup rejects canceled pipelines.
The extension logs the consumer, comparison commit and reuse in `browser-proof`.

The graph and release lanes keep `CI_CHANGED_BASE`. The primary workflow also
runs the sjer.red and wiki targets whenever the cumulative release comparison
requires their tested bundles. Sites consumes this pipeline's own artifacts.

A merge train runs the same three workflows, but only when a member changes
`ci/ci-playwright/**`: a new browser image discards every cached result, and one
workflow cannot run every suite uncached within its limit.

The Scout design audit is outside all three: `src/pipeline/lanes/scout-design-audit.ts`
runs its own servers and seeded backend from the same image. A pull request
touching a Scout surface (or the design system, the audit, or the boot) emits
`scout-design-audit-public`, `-docs`, and two parallel app shards (`-app-1`,
`-app-2`) for the surfaces it reaches. All selected golden routes run on
Chromium desktop and mobile. When a trusted Merge Train selects both public
and docs, these two jobs run complementary halves of the combined site tests.
Check both reports for a site failure. A single selected site still runs its
whole suite in one job. The nightly extended request emits
`scout-design-audit-nightly`, the complete 934-case matrix in 16 shards, and
Temporal requires it green. Neither lane writes a golden.

Full verification requests 7 CPUs and 20 GiB. Each app shard requests
1.75 CPUs and 4 GiB. Each public or docs shard requests 1.5 CPUs and 4 GiB.
The same requests apply when a trusted Merge Train selects all four checks.
Two full verifications and one set of audits request 20.5 CPUs and 56 GiB
from the compute queue's 23 CPUs and 62 GiB. Remaining shards wait for
capacity. These reservations limit competition between browser checks and
concurrent verification jobs.

Each audit runs one Playwright worker. Leaf verification keeps its own tier.
The full nightly audit and general browser workflows request
3 CPUs each, except on trusted pushes to the default branch. There, primary
and Apps request 2.5 CPUs each. Media still requests 3 CPUs.

The nightly extended request also emits the three browser workflows, running
every suite of each partition and publishing no bundle.

Playwright image-promotion pull requests and manual browser benchmarks keep a
single workflow that runs the full selection. Historical main revisions that
predate the partition also run the full selection in `playwright-e2e`.

## Dependency caches

When the typed `woodpecker-ram-scratch-enabled` flag is on, the ordinary
`verify`, `tofu-validate` and `playwright-e2e` execution pods carry their
lane's profile from `src/pipeline/ram-scratch.ts`. Verify mounts an 8Gi tmpfs
TMPDIR and a 4Gi private Gradle home; the browser and OpenTofu validation lanes
mount a 4Gi TMPDIR (OpenTofu validation holds the provider plugin cache, about
1.5 GiB for every pinned provider). Each profile adds its whole tmpfs allowance
to the lane's limit, while the request stays the lane's measured tier (tmpfs
pages included): full verify (`TURBO_VERIFY_TIER`)
requests 7 CPU / 20Gi with a 36Gi limit. Trusted pushes to the default
branch normally reuse the train's cache, so they request 5 CPU / 16Gi
with the same limits. Nightly extended tests request 4 CPU / 12Gi.
Nightly coverage retains the full reservation. Leaf-scope PR verify
(`TURBO_VERIFY_LEAF_TIER`) requests 4 CPU / 10Gi with the same 36Gi limit,
browser requests 4Gi with a 16Gi limit, and OpenTofu validation requests 2Gi
with a 16Gi limit. `isLeafVerifyPr` (`src/pipeline/tiers.ts`)
selects `TURBO_VERIFY_LEAF_TIER` only for pull-request pipelines (including
`ready_for_review` transitions) with a non-empty, non-truncated (`< 300` files)
diff where every changed path lies under `packages/<pkg>/...` across at most
two distinct packages outside `NON_LEAF_VERIFY_PACKAGES`. Manual runs and
credentialless hosted-automation PRs keep the full tier. So do PRs with
root, script, CI, heavy toolchain or shared package changes.
Kueue admits on those requests, so inside the 23 CPU / 62Gi compute quota the
cluster runs at most three full verify pods (21 CPU / 60Gi), up to five leaf
verify pods (20 CPU / 50Gi), or one full verify pod alongside four leaf verify
pods (23 CPU / 60Gi). Every queue, with the RAM workspace pool's 13Gi, fits the
node's allocatable memory plus the budget's stated 8.25Gi memory overcommit. Homelab admission adds memory-backed volumes only to
a profiled lane's single execution container, preserving clone, service,
checkout, and report storage. The production inventory enables the flag, while
the runtime fallback stays off. Owner manual benchmarks on `ci-canary/`
branches still accept the `scratch` feature only for the `verify` profile.

The admission graph includes the canary and every scratch lane when inspected
with `bun src/dump-steps.ts --include-canaries`; the root admission-budget
check uses that graph to verify coexistence with ordinary workflows.

Source caching is controlled by the typed `woodpecker-source-cache-enabled`
flag. The production inventory enables it; the runtime fallback remains off.
Branches under `ci-canary/` have beta targeting. The
configuration service uses the `woodpecker/prod` Flags deployment; unavailable flags
keep ordinary checkout active and invalid values fail visibly.

Ordinary Kubernetes checkouts explicitly use the trusted deployed catalog's
digest-pinned Git plugin with `depth: 0` and `partial: false` for full history;
the plugin's default partial mode would override the depth. Tag events also
fetch tags. Clone, command, and service pods all carry the workflow step key,
commit, and branch/pipeline annotations for I/O attribution, plus their resource
bounds and tokenless service account. Checkout-free and local workflows retain
their own startup paths.

When enabled, the deployed digest-pinned service image supplies a trusted
clone helper. Its preparation and checkout containers alone mount the main or
approved-PR source PVC, plus the separate coordination PVC. A pinned BusyBox
image from the deployed extension's catalog prepares ownership of the empty
workspace and cache mount roots without traversing cached objects. This is
required because the ZFS driver's ownership policy excludes RWX claims.
The helper then runs as UID/GID 1000. A final trusted container transfers only
the private workspace and `.git` directory roots to the root build user so later
Git commands pass ownership checks. It does not mount the source cache or
traverse objects. All three containers use the tokenless CI service account and
disable privilege escalation. Unapproved automation uses ordinary
checkout. Each cache entry contains depth-one Git objects, a shallow boundary,
and an exact repository/commit/tree manifest. No Git config, hooks, credentials,
dependencies or build output enter it. The helper checks object integrity,
copies objects into a private `.git`, and materializes every tracked path with
its original mode and symlinks. Origin and later history fetches remain usable.

Clones hold a shared GC lock and an exclusive per-commit lock. This collapses
simultaneous misses and prevents collection during reads. The existing Temporal
cache maintenance activity runs every five minutes, evicting entries unused for
seven days and then the oldest entries above 8 GiB in each 20 GiB data claim.
Disabling the flag rolls back checkout behavior without deleting claims.
`CI_CHECKOUT_DIAGNOSTIC` logs cache outcome, whether a miss published its
snapshot, source SHA, object bytes downloaded, fetch/materialization time, and
total helper time; object bytes exclude network protocol overhead.

Every snapshot is a complete depth-one object store (about 1.16 GiB), and ZFS
charges each block clone to the claim's quota in full, so collection alone
cannot bound a claim: a burst of distinct commits between two runs fills it,
after which even the preparation container's `chown` fails with EDQUOT. A miss
therefore reserves its snapshot's size in the claim before fetching
(`src/checkout/admission.ts`) and publishes only while every published and
in-flight snapshot stays under a ceiling of the claim's `statfs` capacity:
70% for proposals and 85% for main pushes and manual runs, so owner pull
requests sharing `woodpecker-source-main` cannot take main's last headroom. A
refused miss still checks out from its own fetch and unlocks the per-commit
lock descriptor that `checkout.sh` hands it, so the commit's other workflows
fetch alongside it instead of queueing. `statfs` reports the claim's ZFS
`quota` (the OpenEBS volume's `quotaType`), 20 GiB for both source claims. A
writer killed mid-copy leaves its reservation behind, still counted; the
collector, which holds the GC lock exclusively and so never meets a live
writer, removes every in-progress copy and any snapshot missing its manifest
on each run. A pipeline emitted before the tier existed carries no
`CI_SOURCE_CACHE_TIER`; for rollout compatibility its misses publish under the
proposal ceiling.

Registry access uses explicit per-lane grants. Image and toolchain publishers
and Scout tag publication receive the scoped Docker Hub publisher identity.
Scout site extraction and immutable image metadata verification receive only the reader Docker configuration from
`dockerhub-pull-woodpecker-ci`. The login helper validates the account and sends
the token through standard input. These grants are main-only; pull-request
commands receive neither registry identity. Publishing and CI toolchain images
use Docker Hub. The publisher verifies the registry catalog's visibility policy
before recording original artifacts. The `CI_GATE_IMAGE` parser accepts existing GHCR
extension digests during deployment transitions.

Shared download caches are paired with explicit tool paths: Bun uses
`/woodpecker/bun-cache/data`, and uv uses `/woodpecker/uv-cache`. The emitter
only supplies a shared path when its declared volume is mounted. Bun's download
cache and its maintenance-lock volume must be mounted together. The trusted
graph mounts that pair on every in-cluster container that runs
`ci/scripts/bun-install.sh`, so no lane downloads its dependency closure into
`~/.bun` on the CI node's OS disk; the credentialless hosted-automation graph
mounts no shared cache. Installed dependencies remain private to each workflow
workspace. Verify and Playwright use `TURBO_CACHE=remote:rw`: each is one Turbo
run in a fresh workspace, so a local cache there would be written and never
read.

Verify also names the first-party `ci-cache` Gradle and `sccache` WebDAV
endpoints in `GRADLE_BUILD_CACHE_URL` and `SCCACHE_WEBDAV_ENDPOINT`.
`grantGradleBuildCache` and `grantSccacheWebdav` give every step carrying those
variables one identity for its trust domain: `ci-main` with
`GRADLE_BUILD_CACHE_WRITE_PASSWORD` in the trusted domain, or
`ci-pull-request` with `GRADLE_BUILD_CACHE_READ_PASSWORD` in the pull-request
domain. `ci-cache` rejects writes from the read user. A cold benchmark drops
both URLs so it measures a build without shared Gradle or Rust compiler outputs.

`cacheTrustDomain` (`src/pipeline/cache-trust-domain.ts`) picks that domain,
and the Turbo team and signing key, for both the PR graph and benchmark
requests. Default-branch work is trusted. A same-repository pull request or
canary benchmark is trusted only when `authorizePipeline` admitted the actor
as owner-controlled, the event is not credentialless hosted automation,
neither the author nor the sender is a GitHub App, and both are in
`CACHE_TRUSTED_ACTORS` (`shepherdjerred`, `derrej`). That list is separate
from the CI allowlist on purpose. Renovate, the owner's Apps, credentialless
automation and every other actor use the pull-request domain.
`test/pr-reachable-secrets.test.ts` pins the full grants each pull-request
shape reaches.

The shared volumes follow the domain too. `cacheSourceSteps` mounts
`woodpecker-source-main` for trusted builds and `woodpecker-source-pr`
otherwise; only the pinned checkout image writes either.

The same environment cuts the bytes verify writes into Rust `target/`
directories. `CARGO_PROFILE_DEV_DEBUG` and `CARGO_PROFILE_TEST_DEBUG` set
workspace crates to `limited` debuginfo (function names and line tables), and
`CI_CARGO_DEPENDENCY_DEBUG=none` makes `ci/scripts/toolchain.sh` write
`[profile.dev.package."*"] debug = "none"` into `$CARGO_HOME/config.toml`,
because Cargo has no environment form for a per-package override. Each Rust
package's `turbo.json` passes the two profile variables through on its cargo
tasks (never the root `turbo.json`, a global input), and the root
`compliance-check`, which every affected run includes, fails a cargo task that
does not. Release profiles, `Cargo.toml` and local builds keep their own
settings, and the config file is identical on main and in pull requests, so
`sccache` keys still match.

### Experimental workspace reuse

Each performance optimization resolves separately. Production defaults enable
Gradle dependency seeds, Bun's explicit copyfile backend, and RAM scratch.
Incremental source fetch, prepared workspaces, and small-check grouping retain
their declared exceptions. Canary targeting remains explicit. Credentialless
automation receives none of these caches.

The production inventory enables the copyfile backend. Every credentialed
step's `bun-install.sh`, including grouped ordered containers, then passes
`--backend=copyfile`. It was meant to let liskov's ZFS pool clone
`node_modules` blocks from the shared cache claim. The pool's block-cloning
savings stayed near 5 GB with it on, so it does not; the golden workspace
below removes the install's writes instead.

### Golden workspaces

A workspace claim may start as a ZFS clone of the golden workspace: a
verified main checkout with dependencies installed, marked by an untracked
`.ci-golden` file naming its commit. The homelab clone policy supplies the
clone; `maintenance-workspace-golden` publishes the golden checkout with
`ci/scripts/publish-workspace-golden.ts`. The source-cache checkout keeps the
clone's Git index, brings in the requested commit's objects, merges shallow
boundaries, and resets, so only differing files are written. It then removes
the marker. The ordinary Git plugin path empties a golden clone first, and a
prepared-seed checkout clears it, since both expect an empty workspace.

The golden also keeps full history (`pipeline/git-history.ts`) under
`refs/remotes/origin/<default branch>`, then garbage-collects what an earlier
generation left unreachable. Its fetch never passes `--depth` (a depth would
cut the golden to that many commits, and a pull request further behind main
would then deepen-fetch in every workspace); a golden that arrives shallow from
a depth-one checkout is completed with `--unshallow`. The ref matters: a
checkout leaves `HEAD` at a depth-one commit, so Git's negotiation advertises no
ancestors and the verification steps' `git fetch --depth=100` would otherwise
re-send every blob the last 100 commits changed. The golden and the steps also
turn off `gc.auto` and `maintenance.auto`, since a workspace is discarded after
its step and nothing reads back the commit graph and pack index that automatic
maintenance writes; setting them in the golden means every clone has them before
its own first fetch.

Both pools keep the most recent 100 commits in a separate pack inside
the full repository. The publisher fetches that pack from its local
checkout, checks its complete contents and tree, and excludes those
objects from the rest of the repository during garbage collection. It
checks the full repository again before publishing. The golden marker
records the pack and its shallow boundaries.

On a trusted Merge Train, attribution, the release rehearsal, Semgrep,
OpenTofu validation and the Apps and Media browser checks take the recent
pack by rename in their private clones. Each retains the named main ref for
negotiation and runs strict full object verification.

Verify and the primary browser job on trusted trains and main pushes, plus
Scout archives on main pushes, use the recent pack after reading page history.
The helper fetches the exact commit into the complete golden clone and reads
Wiki and Scout dates with Starlight's Git log rules. It links the recent pack
into a fresh object store, fetches the target locally, verifies the entire
result, and retires the old store. The publisher's golden stays intact.

The helper records the revision and dates in `.git/ci-page-dates.json`.
Verify and browser builds check that revision against HEAD and the pipeline.
Each site's Turbo build hashes only its own map, `WIKI_PAGE_DATES` or
`SCOUT_PAGE_DATES`. Scout release builds also read the Scout map. An
incomplete golden, a mismatched receipt or a missing page date fails the job.
Earlier revisions without a reader and goldens without a recent pack keep the
full store. A page checkout requires a golden clone, including when restoring
a prepared workspace. The diagnostic includes object writes from both the
origin fetch and the local fetch.

`verify` and `train-gates` fetch the train with the same history depth as
main and check its exact parent. A two-commit fetch would make that parent
a shallow boundary again and hide the common ancestors of member branches.
Both jobs can deepen for older members. The browser checks compare the
train directly with its parent. Semgrep disables automatic repacking before
fetching either history and still requires a merge base. Recent checkouts
never publish a shared source snapshot.

The NVMe publisher also builds a self-contained depth-one store in
`.git/ci-compact` from the same verified local commit. After checking the
objects and tree, it sets `compact: true` in the marker. The RAM publisher
excludes this store and omits that field. Older markers remain valid.

On a Merge Train, the Scout design audits, alert-dashboard SQLite check,
Trivy scan and resume build only need the requested tree. When their source
cache checkout finds a marked compact store, it keeps the index and installed
dependencies, moves the compact objects into fresh Git metadata in the
private clone, and fetches the delta from origin. It runs the same strict
full object check and verifies the requested commit and tree. The checkout
diagnostic reports `compact: true`, the fetched bytes and timings. These
jobs trade an extra fetch on a cache hit for checking fewer objects, and
neither wait for a shared snapshot writer nor read or publish its objects.
A damaged marked store fails checkout.

On trusted default branch pushes, image publication, Apps and Media browser
tests and independent site builds use the recent pack. Their selectors
prove that each comparison commit is an ancestor and fetch more history
when needed. If the image selector cannot prove ancestry, it rebuilds all
eligible targets and requires exact smoke checks.

Catalog reconciliation, the SQLite check, the resume, npm and OpenTofu
archives and Delivery registration use the current tree. CI image
registration, OS scans and Helm publication also use that tree. They
read published digests, pipeline handoffs and Delivery records to identify
the artifacts and previous releases they need. Manual runs keep their
existing checkout.

On main, Scout skips a source rebuild when its only matching paths are
`package.json` or `turbo.json` and the two revisions differ only in
reviewed standalone checks. The selector reads both files at each commit
to catch build consumers and unexpected task options. A new Scout backend
digest always builds both site archives. Lockfile changes, other Scout
inputs and uncertain comparisons also keep the build.

The golden's own `git gc` writes a commit graph of its complete history. Every
checkout leaves its clone shallow, and Git neither writes nor reads a commit
graph in a shallow repository, so the checkout deletes the clone's graph, and
any graph a cached snapshot still carries, before its integrity check.
Published snapshots therefore never carry one. A kept graph lists real parents
for commits the shallow file cuts off, which `git fsck` reports as
"commit-graph parent list for commit … is too long" (main pipeline #21686).

Concurrent checkouts can each map several GiB of packed history. The helper
asks Git to map 64 MiB windows and retire unused windows at 512 MiB per
process. These settings apply only to pack mappings in helper commands.
Total memory can exceed this limit. Each `CI_FSCK_DIAGNOSTIC` reports
the integrity check's elapsed milliseconds, peak resident bytes when available
and exit code. The helper still runs `git fsck --strict --full --no-reflogs`
and checks the requested commit and tree.

Only steps whose workspace is a golden clone benefit: source-cache checkouts of
work events (`woodpecker-source-cache-enabled`). Credentialless automation
pipelines, non-work events and prepared-seed steps (performance pipelines) clear
or never clone the golden and fetch as before. A main more than 100 commits past
the golden sends the same bytes as before, never more.

The golden step also runs `uv sync --locked --compile-bytecode` for The Storm's
Python learning project (`packages/the-storm/tools/learning`), with the shared
uv cache mounted as verify mounts it, after the Bun install and before the
history fetch. A workspace then inherits the roughly 1 GB environment instead of
writing it when verify's learning tasks miss the Turbo cache. uv picks the mise
toolchain's Python, so the venv links to that install rather than to the cache's
`UV_PYTHON_INSTALL_DIR`; packages are copied out of the cache, so site-packages
are self-contained. Those tasks still run `uv run --locked`, which finds the
environment in sync and changes nothing until the lockfile moves; if the
interpreter link ever stops resolving it only rebuilds the environment, as
before. A failing `uv sync` fails the refresh loudly and publishes no golden;
there is no fallback.

RAM workspace claims clone the RAM pool's own golden, since ZFS clones only
within a pool. `maintenance-workspace-golden-ram` mounts the NVMe golden claim
at `/woodpecker/golden`, read-only, and the RAM golden claim at
`/woodpecker/golden-ram`. `ci/scripts/publish-workspace-golden-ram.ts` syncs
the published NVMe tree into the live RAM tree in place (`syncTree`, `rsync
-aH --delete-before`), so obsolete packfiles are removed before replacements
are written and a reseed rewrites only files that changed (the retained RAM
snapshot holds only those blocks). The tree is unmarked while it changes,
keeps UID 1000's ownership, and gets the marker last. It installs nothing, and
it fails when the NVMe golden has no marker. Only these two maintenance steps
may mount the golden claims, and the RAM seed only with the NVMe golden
read-only (homelab `ci-pod-guard.ts`).

Incremental source misses copy and verify recent immutable objects before
advertising a temporary negotiation ref. Fetch still requests the exact SHA;
the helper validates its commit and tree and removes the temporary ref.
Diagnostics distinguish the seed SHA from the requested source SHA. A seed
over 2 GiB starts a fresh fetch instead, bounding accumulated objects across
successive incremental generations within the existing source-cache GC budget.

Prepared workspaces use immutable generations on `woodpecker-workspace-seeds`
(60 GiB), copied with the filesystem clone facility into each private workflow
volume. A fingerprint covers the image digest, platform, dependency manifests,
lockfile, patches, linker configuration, tool pins, and seed implementation.
The source SHA is separate, allowing an unchanged dependency closure to serve
a newer source tree. Git's index and hard reset apply source additions,
renames, and deletions after restoration. The frozen Bun installer remains
authoritative. Only tracked source and installed dependency directories enter
a seed; Git configuration, credentials, hooks, and untracked build outputs do not.
Relative dependency links must remain inside the workspace.

Only default-branch manual maintenance publishers can write the seed claim;
the source must equal the latest fully successful main push, including for
direct manual requests. Superseded or unverified requests publish no seed.
Native Kubernetes admission makes every other container mount read-only while
leaving CSI mounts read-write, as required by shared ZFS volumes. Readers hold
the shared seed lock through copying; publication and collection take it
exclusively. Collection retains two generations per profile and publication
defers above 70% filesystem use. Missing compatible seeds are ordinary cold
starts; invalid published identities fail visibly.

Gradle retains a private writable home. Seed publication copies only its
`modules-2` dependency cache, excluding lock files and `gc.properties`.
Consumers clone that immutable cache into private Git metadata before releasing
the reader lock and set `GRADLE_RO_DEP_CACHE` there. Daemons, journals, mutable
homes, and build outputs are never shared. Gradle itself comes from the pinned
mise image; this repository does not use a Gradle wrapper distribution cache.

Prettier uses content validation with a private cache file per shard/job and
atomic publication only after every chunk succeeds. Plugin lock, runtime,
configuration, ignore, and package-manifest changes invalidate results. Main
and PR results occupy separate 128 MiB claims; admission forbids PR access to
the main claim. Four recent configuration keys are retained per shard.
Typed ESLint remains unchanged. Turbo diagnostics retain sanitized file hashes
and declared variable names for input auditing, never environment values.

The grouped `small-pr-checks` prototype is selected only for trusted PRs where
both release rehearsal and SQLite checks were selected. It shares checkout and
installation while preserving per-container credentials, resources, timeouts,
and failure status. Both checks run after an independent check fails; a failed
shared setup prevents either check from claiming success.

### Benchmark request contract

A signed owner manual request on main or `ci-canary/` may supply all five
variables below. The route is exclusive: it emits one verify/browser workflow
and diagnostic handoffs, with no application artifact publication or releases.
Other work continues to use normal selection.

| Variable               | Values                                                     |
| ---------------------- | ---------------------------------------------------------- |
| `CI_BENCHMARK_PROFILE` | `verify`, `browser`                                        |
| `CI_BENCHMARK_SOURCE`  | Exact 40-character pipeline commit SHA                     |
| `CI_BENCHMARK_VARIANT` | `baseline`, `candidate`                                    |
| `CI_BENCHMARK_CACHE`   | `cold`, `warm`                                             |
| `CI_BENCHMARK_FEATURE` | `incremental`, `prepared`, `gradle`, `copyfile`, `scratch` |

Candidate requests enable only the named optimization and require its beta
flag to resolve true. Cold runs use a private source-cache destination and
disable Turbo result reuse; incremental candidates may negotiate from a
different verified shared SHA. Download caches remain warm, so this is a cold
source/result comparison rather than a purge of production package caches.
The private source cache lives under the workflow's `.git` directory, keeping
it writable by the clone user, outside build inputs, and on the workspace volume.
Warm runs use ordinary exact-SHA source and signed Turbo result caches. A moved
source, conflicting maintenance/platform/corpus parameters, or disabled
candidate is rejected. A fixed canary branch allows repeated pairs while main
continues advancing. `CI_IO_FIXED_CORPUS` is not used by this route.

Verify fetches the frozen commit's immediate predecessor before selecting its
coverage baseline when no verified changed base is available. Fetching main
alone does not remove a canary checkout's shallow boundary after a squash merge.
A missing predecessor stops verification before an empty baseline can be exported.

### Extended verification request contract

Test steps in the `extended` tier (suites that start PostgreSQL, the Temporal
test server, ffmpeg or a game server, or exceed a three-minute p50) do not run
on pull requests. A Temporal schedule runs them nightly on main through this
manual lane. The signed owner manual request must target the default branch
and supply both variables; the dispatcher sets the pipeline message to
`ci-extended-verify/<request>`, which the extension does not read.

| Variable              | Values                                                    |
| --------------------- | --------------------------------------------------------- |
| `CI_EXTENDED_REQUEST` | The dispatcher's request identity, an RFC 9562 UUID       |
| `CI_EXTENDED_SOURCE`  | Exact 40-character SHA of the newest verified main commit |

The route is exclusive: it refuses `TOFU_PLATFORM_*`, `CI_MAINTENANCE_*`,
`CI_BENCHMARK_*` and corpus variables, a pull-request or push event, another
branch, or a non-owner actor, and the maintenance and benchmark routes refuse
`CI_EXTENDED_*` in turn. The typed `woodpecker-extended-verify-enabled` flag
gates it; a disabled flag or a hosted-automation actor receives HTTP 403 before
any forge read, and a malformed request receives HTTP 400. The production
inventory keeps the flag off until the extension image and the Temporal
dispatcher run the same revision.

The ten nightly workflows share four one-slot concurrency groups on the
eight-slot general PR agent. Woodpecker assigns a slot before Kueue admits
the first pod, so the nightly run can hold at most four slots while a train
waits. Group members run independently. An earlier failure does not cancel
later checks in its group, and two copies of the same workflow cannot overlap.

| Group                        | Workflows                                               | Combined step timeouts |
| ---------------------------- | ------------------------------------------------------- | ---------------------: |
| `paper-e2e-nightly`          | Paper gameplay and all-module trials                    |                210 min |
| `paper-smoke-nightly`        | Paper smoke, Playwright apps and media, CI coverage     |                220 min |
| `scout-design-audit-nightly` | Full Scout audit                                        |                120 min |
| `verify-extended`            | Extended tests, primary Playwright and browser coverage |                195 min |

Keep each group's total below the dispatcher's five-hour deadline. The
remaining time covers checkout and queueing. Inspect workflow start times
separately from pod scheduling when diagnosing a delay.

An admitted request emits one `verify-extended` workflow. It uses verify's
image, resource limits, caches and trusted Gradle write identity. Its lower
CPU and memory requests leave room for train checks while extended suites
wait for services. It runs `bun run verify:extended` under `run-with-diagnostics.ts`
with a 90-minute bound, serialized by the `verify-extended` concurrency group,
and routed to the PR pool at draft priority. It holds no release, publication
or deployment credential, and `CI_CHANGED_BASE` is empty because the tier runs
every extended suite. Diagnostics publish as `diagnostics-verify-extended.json`
in the handoff bucket. With RAM scratch on, the step carries the
`verify-extended-v1` profile, verify's own allowance under a separate key, so
private PostgreSQL clusters land in tmpfs. Both variables are echoed into the
step's environment.

The request emits a second, independent workflow, `paper-smoke-nightly`: the
Paper and fake-brain services and the ten-minute smoke from
`lanes/storm-e2e.ts`, which left the pull-request graph with the Playwright
lane (`playwright-e2e` is `defaultBranchOnly`, with a `pullRequestInclude` exception for `ci/ci-playwright/**` so an image promotion PR still runs it before auto-merge). It runs in a different group
from `verify-extended` and shares the request's draft-priority PR-pool routing. The dispatcher treats the pipeline as green only
when both required workflows are present and succeed, so a red or missing `paper-smoke-nightly` fails the night.
Two more Paper workflows, `paper-e2e-nightly` and `paper-full-nightly`, set `allowFailure`: their test failures reach Test Engine but leave the night green.

Woodpecker starts the manual pipeline at main's tip. When `CI_EXTENDED_SOURCE`
is the tip, the workflow runs there. When it is behind the tip but still the
newest verified main commit and the source cache is on, the workflow checks
that commit out in place of the tip, exactly as maintenance does. Otherwise
the extension emits a clone-free `extended-superseded` receipt instead of
running, and the dispatcher selects the newly verified source on its next run.
`bun src/dump-steps.ts` includes the step so the admission-budget and
credential checks cover it; `--include-canaries` adds its scratch profile.

`CI_CHECKOUT_DIAGNOSTIC`, `CI_BOOTSTRAP_DIAGNOSTIC`, and
`CI_INSTALL_DIAGNOSTIC` separate source, toolchain, and install time. Retained
Turbo summaries provide task/cache evidence; `toolkit ci timings --json` also
keeps native queue/startup phases distinct from process timings. Device-write
and memory measurements must come from node telemetry, including a settling
window after completion and the amortized image/seed refresh cost. A task's
logical object-byte count is not a physical NVMe-write measurement.

Scratch verification benchmarks additionally retain resource samples inside
`diagnostics-verify.json`, starting before installation and finishing after the
command exits. The dependency-free wrapper reads cgroup v2 memory current/peak,
limit and event counters plus both scratch filesystems every ten seconds and at
completion. Candidates require two distinct tmpfs mounts. Samples report each
tmpfs's capacity, usage and available bytes; a disk baseline reports shared
filesystem capacity, which does not measure that directory's size. Usage peaks
between samples can be missed, while the cgroup peak/events are cumulative.
Missing counters, changed limits, resets, or a truncated collection cannot pass
the resource diagnostic gate; an existing command failure keeps its exit code.
The fresh-process diagnostic transfer uses a bounded stdin pipe, independent of
both candidate tmpfs and baseline workspace space, with no sample data in argv.
Ordinary workflows do not start this sampler. Physical SSD writes and foreign
workload isolation still require node telemetry and native CI evidence.

Nothing a step writes should land on the container's writable layer, which is
the CI node's OS disk. Shared Bun installs extract into `bun-cache/tmp`, beside
the data directory, so extraction is a rename on the cache volume rather than a
copy from `~/.bun`; the cache collector clears it under its exclusive lock.
`ci/scripts/toolchain.sh` points `TMPDIR` at `/woodpecker/tmp` on the workflow
volume.

Toolchain caches that tools otherwise keep in the home directory are separate
shared claims, mounted by `withSharedToolCaches` on every trusted container
that sources `ci/scripts/toolchain.sh`: the tool cache (`XDG_CACHE_HOME`,
`NUGET_PACKAGES`, and `BUN_INSTALL` for `bunx` inside tasks) on every scope,
plus Cargo's registry and Git caches, Go's module and build caches,
and uv's Python installs on the full scope (`sccache` uses WebDAV on
`ci-cache`). OpenTofu validation also mounts the Go module and build caches.
Its provider plugin cache remains private to each validation.
Gradle's writable user home stays
on each workflow's volume at `/woodpecker/gradle`: its cache locks require
communication between processes, which separate pods cannot provide. The
toolchain preamble overrides shared Gradle paths from older pipeline definitions
so the source repair takes effect before the extension itself is deployed.
Cargo has no variable for its caches alone, so the toolchain preamble links
`~/.cargo/{registry,git}` to the mounted claim instead of moving `CARGO_HOME`.
The root `turbo.json` passes every such variable through strict env mode so
tasks inherit them; `BUN_INSTALL_CACHE_DIR` is deliberately not passed, because
it names the collected cache whose readers hold the collector's lock. None of
these caches has a collector: Cargo and Go expire or bound
their own entries, and the homelab's per-claim usage alert covers the rest.

Tools the pinned CI image lacks are installed by `toolchain.sh` at runtime,
once per pod, into `MISE_DATA_DIR=/opt/mise`, the container's writable layer
on the CI node's OS disk, for as long as the image pin trails `.mise.toml`.
When the typed `woodpecker-mise-shared-installs-enabled` flag is on,
`withSharedMiseInstalls` mounts the `woodpecker-mise-installs` claim at
`/woodpecker/mise-installs` on every trusted container that sources
`toolchain.sh`, whatever its scope, and the emitter sets
`MISE_INSTALLS_DIR=/woodpecker/mise-installs/installs`,
`MISE_DOWNLOADS_DIR=/woodpecker/mise-installs/downloads` and
`MISE_SHARED_INSTALL_DIRS=/opt/mise/installs`. `MISE_DATA_DIR` stays
`/opt/mise`, so the image's shims and versions keep resolving; only the
versions the image lacks install onto the claim, once per node. mise's own
lock files guard one tool's install but not its rebuild of every tool's runtime
symlinks, so `toolchain.sh` holds an exclusive `flock` on
`/woodpecker/mise-installs/.toolchain-mise.lock` around every mise call. The
claim is a ZFS LocalPV dataset on the CI node, so every pod shares one kernel
and the lock is authoritative; it frees when its holder exits, and a waiter
gives up after 20 minutes naming the holder. The root `turbo.json` passes the
three variables through so shims inside tasks resolve claim-installed versions.
The preamble opens the claim root, the installs directory and a Postgres
installed there to the `nobody` test user the same way it does for `/opt/mise`.
The claim has no collector and no dedicated alert: the homelab's per-claim
usage alert names it when it fills, and pruning versions absent from main's
`mise.lock` is deferred until then. The production inventory keeps the flag
off; `ci-canary/` branches receive it through the beta-stage rollout. The
credentialless graph mounts nothing.
The source-cache clone copies Git objects with the filesystem's clone facility
(`cp -f --reflink=auto`), which ZFS turns into a block clone within the pool.
A golden clone already holds read-only Git objects, so `-f` replaces any such
destination file instead of failing on it.

## OpenTofu PR checks

Selection retains the existing per-stack path guards. Selected PR plans and
validations then run as ordered containers in one `tofu-pr` workflow, sharing
one checkout and one filtered Bun install. Each container keeps its original
credentials, mounts, resource bounds and timeout. A failed required container
fails the workflow and the completion verdict. Main applies stay separate.

The setup and plan containers install only Bun and OpenTofu. Plans retain the
shared provider-cache lock and use a private temporary `TF_DATA_DIR`, removed
on success or failure, so backend initialization never persists credentials
in the shared checkout. Schema-only validation retains its independent data
directory and does not use the shared provider cache.

## Agent pools and admission

Marking a draft ready emits Woodpecker's signed `pull_request_metadata` event
with reason `ready_for_review`. It selects the full PR graph without another
commit. Title, label and other metadata changes select no work: the extension
returns an empty configuration set and Woodpecker records no pipeline, so the
edit takes no agent slot, workspace claim, pod or GitHub status. Tag, release,
cron, closed-PR and feature-branch push events end the same way. A refusal
stays an error response and never becomes an empty success. Ready events
retain PR credential approval and cache namespaces, and use the PR merge base.
Completion checks the native metadata statuses from its own pipeline. The
server maps only that completion workflow to the existing required
`ci/woodpecker/pr/ci-complete` status. Toolkit selects the newest matching PR
or ready-event pipeline and rejects draft-only evidence at the same SHA.

Native cancellation can miss ready events and target-branch changes. After
producing an authorized PR configuration, the extension cancels older PR and
ready-event runs for that exact PR, including duplicates at the same commit.
It revalidates each
pipeline immediately before cancellation and never cancels newer runs, main,
or another PR. Metadata edits and unapproved automation do no cleanup.
The entire best-effort lookup has a three-second deadline; API failure leaves
the replacement verification intact and emits a bounded warning.

Draft pushes run a three-minute preflight for formatting, frozen lockfile
consistency, conflict markers and secrets in the proposed commit history.
The filtered install includes root formatting plugins and script dependencies,
with lifecycle scripts disabled.
They create no merge verdict or browser/Tofu/rehearsal jobs.
Hosted automation and dependency proposals from the repository bot stay
credentialless until the owner's approval covers the exact head commit. The
extension identifies dependency proposals by the signed GitHub source ref
`chore/renovate-bundle-<16 lowercase hex digits>`.
Once approved, these ready PRs run the full affected verification graph.
Automated PR review runs outside Woodpecker in Temporal (`ci/code-review`).

Deploy the ready-event compatibility path and server status-context template
before enabling draft preflight. The server change requires a drained rollout;
observe a real ready transition through full CI before changing draft coverage.

`routing.ts` assigns Kubernetes workflows to PR, PR-light, main, maintenance,
or completion agents. A PR targeting the default branch still uses the PR pool;
only a push or manual run on that branch uses main capacity. Benchmark and
extended-tier runs on the default branch are background work in the PR pool
at draft priority, below every ready PR, and leave main's reservation intact.
Temporal maintenance (`CI_MAINTENANCE_KIND`) uses its own one-slot
`maintenance` agent, so it never waits behind the PR backlog, and is admitted
at main's priority. It is rare, capped at one workflow, and Kueue never
preempts, so it only passes waiting work. Native workflows keep their host
labels.

A PR workflow with no services whose every container is in the light, scanner
or contained tier (`isPrLightWorkflow`) uses the `pr-light` agent instead of
`pr`: today the scanners and the draft preflight. Its pods
join the reserved `ci-light` queue, which the admission-budget check proves
holds every `pr-light` slot's largest pod (the checkout or the step) at once,
so a light check never waits behind verify for a slot or for quota. Verify,
browser, medium, Gradle, Cargo, dry-run and service workflows stay in `pr`.
Main pushes keep these workflows in the main pool, and background work stays
in `pr`.

The step dump (`dump-steps.ts`) records a `checkout` tier on every workflow
that clones, so the admission check can size a reserve that holds a whole
workflow, not only its step.

When the typed `woodpecker-ram-workspace-enabled` flag is on, the workflows in
`RAM_WORKSPACE_STEP_KEYS` (`verify`, `sites`, `scout-site-archives` and
`tofu-validate`) use the `pr-ram` pool instead of `pr`, or `main-ram` instead
of `main`, at the same admission priority (`pr-ram` has 4 of the 12 pull
request slots and `main-ram` 2 of main's 10; the admission budget explains
why). Those agents create RAM workspace claims, which the homelab routing policy keeps on liskov's RAM pool or,
labelled `nvme-degraded`, moves to NVMe. Background work, gates and every other
workflow keep their pools. Only the agent label changes: resources, services
and commands are the same either way. The production inventory enables the
flag; `ci-canary/` branches have beta targeting, and an unavailable flag keeps
the declared production default.

With RAM workspaces enabled, trusted Merge Trains send only `verify` to
`pr-ram` at `ci-main` priority. A train replaces individual PR checks, so it
can use those slots while main publishes site archives. Train OpenTofu
validation stays in `main-ram`. Both agents use the same workspace class
and share the compute quota. With RAM workspaces disabled, train verification
uses `main`.

On a trusted train with one PR, `verify` runs all the root checks and
`ci-complete` requires it to pass. A failure goes back to that PR's owner.
Multi-PR trains also run `train-gates` in a separate checkout to identify the
member that broke a check. Trains using the isolated pull request cache keep
that separate checkout even with one PR.

Trusted Merge Trains share the general `pr` pool for attribution and the
two Scout app audit shards. Two concurrent trains can use six of the eight
general slots for these checks. The public site audits can use the other
two slots so all three long Scout audits per train can start while main
publishes. The shorter docs audit stays on `main`. Draft preflight uses
`pr-light`.
Semgrep and Trivy use the four-slot `pr-light` reserve while they meet its
service and resource limits. A scanner that outgrows those limits stays on
`main`. This leaves main workers available to publish while trains run.

These checks keep `ci-main` priority, NVMe workspaces, trusted main source
cache and resource requests in both RAM flag modes. Main pushes and the
completion reserve keep their existing routing.

Every container of a RAM-routed workflow starts with an EXIT trap. When the
container fails and its `/woodpecker` workspace is a `zfspv-pool-ram` dataset
with under 1 GiB available (at its 12Gi quota or on a full pool),
`ci/scripts/ram-workspace-enospc.sh` prints one line naming the pool, the space
left and the `CIRamPoolSpaceLow` alert, so an ENOSPC failure does not read as a
test failure. The trap always exits with the container's own status, `df` is
bounded by a 5-second timeout, and a checkout older than the script fails
exactly as before. `bun src/dump-steps.ts --ram-workspace` dumps the
pull-request graph routed as the flag routes it.

The checkout-free `ci-complete` workflow uses its reserved `completion` pool
with the trusted `CI_GATE_IMAGE` policy image and no checkout or services. It
requests 250m CPU, 512 MiB memory, and 1 GiB ephemeral storage within the gate
reserve. The generator's exported step model includes the dynamic completion
workflow in admission and credential checks.

Signed `pr_draft` state selects draft preflight and admission priority. Main has the highest admission priority;
Kueue preemption remains disabled and production pod priority is unchanged.
Workflow labels carry admission priority through clone, service, and command
pods; each agent fixes its queue label.

Deploy mandatory-label agents and their queues before activating routing.
Before allowing old and new agents to overlap, drain configurations generated
without the shared Paper smoke concurrency cap (it now runs nightly with its own group). Retain the legacy agent until
all unlabelled workflows have finished; then remove it through the normal
declarative release path. Routing labels prevent it from claiming new work.

## Retained task diagnostics

Merge Train verification stops Turbo on the first failed task, including
when a split has narrowed the train to one PR. A failure blocks landing.
Owners can use a full PR run (`CI_FULL_PR_VERIFY=1`) to collect additional
failures in one pass. Main and full PR runs continue through the task graph.

Credentialed verify and browser workflows publish a sanitized JSON artifact to
the private `ci-handoff` bucket after their commands finish, including failures.
Retrieve it using the existing authenticated SeaweedFS AWS profile:

```bash
aws --profile seaweedfs s3 cp s3://ci-handoff/6920/diagnostics-verify.json -
aws --profile seaweedfs s3 cp s3://ci-handoff/6920/diagnostics-playwright-e2e.json -
```

Replace the pipeline number with the run under investigation. Records include
the commit, workflow, invocation timestamps, original exit code, selected browser
packages, and fresh Turbo task hashes, cache results, dependencies and timings.
They exclude raw summaries, commands, logs, input contents and environment values.
Sanitized relative input paths and their hashes are retained for cache audits.
Retries replace that workflow's record; check its timestamp before interpreting
it as evidence for a running retry. Queue and pod startup times remain available
from `toolkit ci explain`; the retained interval begins after toolchain bootstrap
and includes dependency installation. Turbo intervals identify execution within
that interval and can overlap.

Records also carry `workspaceUsage`: the finished workspace's filesystem usage
and the apparent (logical) bytes of fixed categories. The categories are `.git`, the
root and package `node_modules`, package build outputs, the root `.turbo`, and
`/woodpecker/tmp` and `/woodpecker/gradle`. Each category is one `du` walk that
counts a hard-linked file once. All of them share a 60-second deadline, and a
category that misses it reports `null`. The measurement is best effort: when it
fails, the record omits it and the step result is unchanged. It is a final
size, not a count of bytes written during the run. Allocated size is not used
because ZFS allocates a write only when its transaction group commits.

Publication uses a 20-second request deadline and bounded retry backoff.
A publication or collection failure fails
an otherwise successful command; an existing command failure keeps its original
exit code. A collection failure publishes metadata with `collectionFailed: true`.
A pod killed before cleanup or an install failure that leaves reporting dependencies
unavailable may have no artifact. Missing diagnostics never mean a cache hit or a
successful run. Credentialless automation does not gain publication credentials.

## Toolchain scopes

Exhaustive verification keeps the complete repository toolchain. Image and
repository automation use the `automation` scope (Bun, GitHub CLI, jq), while
Helm/GitOps publication uses `deployment` (Bun, Node, GitHub CLI, jq, Helm,
ArgoCD, AWS CLI). OpenTofu containers use `tofu` (Bun and OpenTofu). These
profiles resolve the checked-out `.mise.toml` pins even when the base image is
older. Docker/buildx and Git remain prerequisites supplied by that image.
The nightly Paper smoke uses `minecraft` (Bun, Java and Gradle), preserving its plugin build,
sidecar preparation, smoke tests and ten-minute bound without bootstrapping
SwiftLint. Its Gradle dependency seed and workflow-local cache paths
use the same preamble as exhaustive verification.
Adding a command to a lane also requires checking its toolchain profile.

## Pipeline authorization

`src/authorization.ts` admits only the owner's named accounts and bots; both
the PR author and the event sender must be trusted, and fork PRs are refused.
Signed requests from other actors receive HTTP 403 before any forge reads or
workflow generation.

Woodpecker also keeps an independent `approval_allowed_users` list in the
repository's server-side settings. Add the exact bot login there when admitting
it in the extension; retain `require_approval: all_events`. The deployed
extension image must include the authorization change before retrying a parked
bot pipeline. The image delivery path below promotes that reviewed policy.

### Native PR stacks and Merge

Register a same-repository git-spice stack on GitHub before marking
children ready. Only registered stacks with trunk `main` and at most
15 open members can issue a cumulative receipt. The extension checks
the signed child head against the live ordered chain. Every ancestor
retains its own actor, exact-head approval and cache restrictions.
The extension's `GITHUB_APPROVAL_READ_TOKEN` needs read access to
pull requests, stacks, reviews, the main ref and commit comparisons.

The top run compares the full change against the current main SHA and
includes both paths of renames. An incomplete comparison enables all
applicable PR lanes. Verification checks the checkout tip and ancestry
through every frozen parent. Refresh stale stacks and rerun the top
pipeline after changing main or a member. The checkout-free
`stack-main-<digest>` workflow follows `verify`. Its digest binds main
and every ordered PR number and head SHA. A receipt from a different
chain cannot authorize landing. All member checks still apply.

When provisioning Merge, add its exact `appLogin` to the server's
`approval_allowed_users` and deploy the matching `MERGE_RELEASE` in
the extension. Keep `require_approval: all_events`. The new actor is
admitted only as the signed sender of a `push` to `refs/heads/main`
with branch `main`. The extension still checks the author and refuses
forks. A matching main push uses normal verification, publication and
Delivery registration. Confirm one physical main pipeline per landing
in Woodpecker. Merge reports duplicate numbers without canceling them.

## Image delivery

The deployed extension image supplies `CI_GATE_IMAGE` for the checkout-free
`ci-complete` workflow in the `completion` pool. Its bootstrap value is the same
digest as the running extension, supplied by the homelab chart, so completion
evaluates pipeline status from trusted policy without cloning a PR or installing
dependencies. Automated PR review runs separately in Temporal and posts the
required `ci/code-review` commit status directly.

Deploy the chart's bootstrap setting before promoting an image that requires
it, and roll back the image and its matching bootstrap value together.

The Paper E2E service loads the staged workspace plugin tree directly through
`EXTRA_ARGS=--plugins .../sidecar-plugins` and copies Bukkit configuration through
`COPY_CONFIG_SRC` into `/data`. The preparation step assigns the plugin tree and
shared log directory to Paper's UID/GID 1000 before writing its startup marker.
Before `/start`, the service reads the Paper pin from
`packages/the-storm/server/plugins.json` and exports `VERSION` and
`PAPER_BUILD`. That read takes effect when this image is the one Woodpecker
is running.
The runner reads databases and recordings from the same `TheStorm` folder named
by `STORM_E2E_STORM_DATA_DIR`. These paths are part of the service contract; an
empty plugin directory or unreadable shared file is a fixture failure.

The config extension is an application image in `docker-bake.json` and
`ci/scripts/images/image-targets.ts`. A main image release builds and smokes its
candidate and registers its immutable artifact. Delivery independently qualifies
the producing pipeline and selects the version in PostgreSQL. Changed extension
code takes effect after that selected image is reconciled and running.

The `image-push` concurrency group serializes image selection and publication.
The image lane enumerates the canonical image recipes and service owners, then
reads their original qualified artifacts from Delivery with the existing CI
publisher identity. Missing originals select fresh builds; authentication,
transport, schema and ownership failures stop the build. Source change selection
uses the extension's whole-successful-pipeline baseline. A completed image step
from a failed pipeline cannot replace that baseline.

No-target and partial builds carry unbuilt artifacts unchanged in the existing
per-pipeline handoff store. Their artifact IDs, producing builds and source
revisions are retained through Delivery's existing `retainedArtifactIds` field.
Fresh candidates identify only outputs built and verified by the current
pipeline. Runtime comparison uses the qualified original digest; Workflow host
versions and routing remain PostgreSQL selections. Git image values and the
retired mutable publication head do not choose reused artifacts.

The shared archive producer also acquires catalog Git sources. It reads the
registry choice frozen by the image job, reuses a qualified original when
available, and otherwise publishes the exact tagged commit's immutable bytes.
Delivery independently verifies the acquisition and its off-cluster replica
before registration can retain it. This job already holds the scoped archive
publisher and Delivery identities, and registration waits for its result.

When a graph change retires a failing lane, the deployed image can still select
that lane for the PR carrying its replacement. Changes under this package are
also inputs to every workflow, so an extension-only PR cannot escape the old
graph. Follow the
[configuration-extension bootstrap procedure](../docs/wiki/src/content/docs/how-to/cut-a-homelab-release.md#bootstrap-a-configuration-extension-graph-change)
to promote the replacement graph through the repository-owned release path.

## Image build caches

Application image releases export final-image cache layers to the registry
with `mode=min`. The persistent BuildKit daemon retains intermediate layers
locally under its existing disk quota and garbage collection policy. This
reduces release-time cache transfers; recovery after losing the local cache
must rebuild intermediate stages. Registry imports remain enabled.

Build progress streams immediately. Only a bounded output tail remains in
memory for transport-failure classification; selectors and manifest queries
retain their complete machine-readable output. Image digest validation,
candidate smoke checks and immutable publication receipts still gate publication.

After the manifest and visibility checks, a single read of the application
candidate by digest supplies both the source label and its runtime fingerprint.
A missing or invalid label blocks publication. The comparison still reads the
qualified original separately. Infrastructure images keep their upstream labels.

## Static-site delivery

Browser checks can start alongside verification. Their workflow installs and
builds its own selected Turbo prerequisites with concurrency two in its own
workspace. The required completion verdict and artifact qualification both wait
for verification and browser success. Delivery activates exact qualified
archives from the immutable artifact bucket.

The sites lane builds selected packages through the repository site catalog
and publishes immutable archives without live storage activation, cache purge,
OpenTofu apply, or ArgoCD synchronization. Each site declares its workspace
filter, changed-path inputs, and deploy target; build inputs outside its package
must also be included in those selectors.

Scout publication resolves its backend from actual fresh outputs or original
qualified artifacts retained from Delivery. PR rehearsals use synthetic
print-only input and publish no archive or selected state. A missing real
publication handoff remains a hard failure.

When Delivery registration is enabled, `sites` can start after verification,
browser checks and the resume build. Scout waits for the backend images.
Each producer runs one build at a time in its own group. The two groups can
overlap. The independent builder checks archive ownership before writing
`independent-site-archives`, even when the selection is empty.
`delivery-publish` requires both producers and combines their receipts into
`site-artifacts` before checking the aggregate against the Scout originals.
During bootstrap without registration, `sites` waits for Scout and writes the
aggregate itself.

For a new site lane, promote and reconcile the configuration extension image
before enabling its hostname. A pipeline generated by the older image cannot
schedule that lane. Include the site's bucket and routing definitions in its
changed-path inputs so the infrastructure release also publishes its content.

## Pipeline cancellation

Repository auto-cancellation in Woodpecker includes `pull_request` only; native
`push` auto-cancellation stays off because canceling every older `main` push
unconditionally would discard completed verification and abort active release
publication. Woodpecker stores that repository setting in its database as
`cancel_previous_pipeline_events`; read it back after changing it through the
repository API.

Instead, when the typed `woodpecker-supersede-main-enabled` flag resolves `true`
on `woodpecker/prod` (with fail-safe `false` if the Flags snapshot is stale or
unavailable), `src/supersede/superseded-main.ts` coalesces older `push`
pipelines on the default branch during `/ciconfig`, so it runs only when a newer
push arrives:

- A candidate `main` push pipeline is classified as **publishing** once any
  post-`verify` default-branch publication workflow derived from
  `buildPipelineSteps` (`images`, `helm-push`, `delivery-publish`,
  `ci-images-register`, site/Tofu/npm archive producers, or release lanes)
  has started; root verification lanes such as `playwright-e2e` remain
  pre-publication. Publishing pipelines are never canceled, except image
  waiters.
- An **image waiter** passed `verify`, has not started `images`, has no failed
  workflow and no publication workflow running. It is canceled when another run's
  `images` is running and therefore holds the `image-push` lock. Without a holder
  it is kept. Publication it already finished (`publish`, `release-please`,
  archives) stays. The newer run compares images and packages against the last
  green main. Browser selection covers changes since the last proven browser
  run. A still-running browser suite does not block cancellation and cannot
  qualify that push as a browser base. Skipped commits get no version set of
  their own.
- When zero active `main` push pipelines have started publication, the oldest
  `running` pipeline is kept so `main` finishes a verification and release cycle
  without resetting its timer during continuous merge bursts.
- Every remaining older candidate is canceled only after GitHub
  `compare/<old>...<current>` confirms `status === "ahead"` (preventing
  out-of-order webhook reverse-cancellation) and an immediate re-read of the
  Woodpecker pipeline confirms it did not start publishing in the meantime.
- Cleanup scans pending runs before running ones. It then reads the latest
  25 pushes on the default branch across all states. If a push from the
  preceding 120 seconds is still compiling or started between scans and
  escaped review, cleanup repeats once after 20 seconds with the same checks.
- Each run logs a structured `superseded-main` JSON summary (`currentPipeline`,
  `canceledPipelines`, `keptPipelines`); cleanup errors log a warning and never
  fail pipeline generation.

## Maintenance lanes

The production inventory enables `woodpecker-maintenance-lanes-enabled`. Main still
waits for exhaustive verification, GitHub releases, npm publication, application
images and charts. Delivery owns deployment. Release-note refinement and CI image refreshes
move to explicit manual workflows. Their failures cannot satisfy or replace
main's verification verdict.

The signed manual request must target the default branch and set
`CI_MAINTENANCE_KIND` to `release-notes`, `ci-images`, or `workspace-seeds`.
The workspace stream has its own default-off Temporal flag. A Temporal dispatcher
also supplies `CI_MAINTENANCE_SOURCE` and a fingerprint. The source is the newest
main push whose pipeline succeeded as a complete release build (verify, images,
helm-push and delivery-publish), not the branch tip: main usually advances
before its pipelines finish. Woodpecker still starts the manual pipeline at the
tip. When the source is still that verified commit, the extension checks it out
through the source cache in place of the tip. Otherwise, or without the source
cache, it emits a no-work receipt and the dispatcher selects again.
Woodpecker's pipeline record and its `CI_COMMIT_SHA` still name the tip, so
every emitted command container sets `CI_COMMIT_SHA` to the commit its workflow
checked out, and pins, image builds and diagnostics report the built source.
The source-cache clone keeps Woodpecker's value and fails unless the commit it
was told to check out is that `CI_COMMIT_SHA` or the request's declared
`CI_MAINTENANCE_SOURCE` or `CI_EXTENDED_SOURCE`.
Maintenance runs on its own one-slot `maintenance` agent at main's admission
priority, sharing one concurrency group across all kinds. Its pods queue for
compute quota like any other workflow and take no slot from the main or PR
agents. `bun src/dump-steps.ts` includes every kind so the admission-budget and
credential checks cover them.

The production inventory also enables the separate
`ci-maintenance-dispatch-enabled` Temporal flag. Both runtime fallbacks remain
off. For a new installation, reconcile the extension image, run both manual
kinds, then unpause `ci-maintenance-dispatch` after the matching Temporal Worker
Deployment is promoted. The schedule is initially paused so
older stable workers cannot receive its new Workflow type. Disable
dispatch first when stopping new work; disable the extension flag to restore
the combined main graph. Already generated pipelines retain their own graph.

Generated release PRs start as drafts. Marking a draft ready requests full CI
and freezes maintenance updates until merge or close. CI image promotion PRs
open ready with squash auto-merge, because every CI step reinstalls a stale
image's missing tools at runtime until the promotion lands; a ready promotion
freezes later candidates the same way.
Publishers re-read draft status and use exact Git head leases before pushing.
The dispatcher retains later candidates and selects the newest verified main
revision after the ready PR closes. Automated review remains required; bot
seat provisioning is independent of lane separation.

Artifact producers consume the release admission verdict before publication.
Superseded releases exit before reading absent handoffs. An admitted producer
still fails on a missing required handoff; there is no deployment pin commit-back.

## Port status

Woodpecker owns verification, images, OpenTofu, Playwright, and releases. The
native macOS lane definitions remain in the repository, but are temporarily
omitted from the generated graph until the Mac agent joins the GUI audit
session (AI-86). A green Woodpecker build during this pause does not include
native macOS verification.
