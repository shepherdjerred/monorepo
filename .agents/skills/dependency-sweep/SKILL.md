---
name: dependency-sweep
description: Run a recurring or on-demand Renovate dependency, security, and cluster update sweep in this monorepo (e.g. from a weekly herdr dispatch). Use when reviewing pending Renovate updates, triaging security advisories, re-evaluating intentional holds, or executing batched dependency PRs.
---

# Dependency sweep

Run a disciplined, low-noise dependency and security update sweep following the
standing policy in root `AGENTS.md` and
`packages/docs/wiki/src/content/docs/how-to/track-a-version-pin-with-renovate.md`.

## Standing policy

- **30-day normal cutoff:** Only adopt routine updates whose release age (and
  transitive versions/digests) is `>= 30` days. Hold unknown release dates.
- **Security acceleration (`< 30d`):** Accelerate only for applicable security
  fixes affecting this repository, preferring the minimum patched version over
  unnecessary breaking majors. Ignore advisories for unused adapters/features
  (record inapplicable advisories in
  `packages/ops-model/src/renovate/dependency-holds.json`).
- **Talos / Kubernetes (`< 30d`):** Only accelerate when explicitly authorized,
  and always pair the source pin PR with the live cluster upgrade and the
  `minecraft-tsmc-0` 0-player gate. Never merge a pin-only Talos/K8s PR.
- **Intentional holds:** Re-evaluate every hold in
  `packages/ops-model/src/renovate/dependency-holds.json` on each sweep in case
  upstream blockers have cleared; update `lastReviewedAt` when reviewed.
- **Frozen archival provenance pins:** Never bump or re-render `managed: false`
  archival pins (e.g., `bluemap/archive-cli`, `minecraft/archive-upgrader`,
  `itzg/minecraft-server-java17-archive`).

## Autonomy boundary (weekly `herdr dispatch`)

- **Auto-execute and land:** Routine `>= 30d` non-breaking bumps and verified
  `< 30d` security patches with clear evidence and green Merge Train CI.
- **Pause and confirm with Jerred first:** Breaking major rewrites (e.g.
  cron→server rewrites), early `< 30d` Talos/Kubernetes upgrades, or unblocking
  an intentional hold that requires live infrastructure/manual steps.

## Intake

1. Check Tracker Forum (`toolkit forum list --json`, `inbox`) and open
   incidents (`toolkit incident check --json`). Post a scoped Forum `discussion`
   for `m`+ sweeps.
2. Gather all three inputs before planning batches:
   - Latest Renovate ranking snapshot from Hub / `renovate-ranking/v1/latest.json`
     (or `bun scripts/tools/renovate-dry-run.ts` when fresh lookup is needed).
   - Open Tracker `AI` issues matching `SEC-`, `CVE-`, `GHSA-`, or dependency
     upgrades (`toolkit tracker issue list --team AI --limit all --json`).
   - Current intentional holds in
     `packages/ops-model/src/renovate/dependency-holds.json`.
3. Before editing, save the raw ranking snapshot outside Git. From the repo
   root run `bun run dependency-sweep --baseline "$download" --capture "$baseline"`.
   Capture validates the ranking schema and refuses to overwrite a previous
   baseline. Record the scan timestamp, base SHA, coverage and lookup warnings.
   Review changes between that SHA and the checkout, including newly added
   consumers. Investigate incomplete coverage with fresh lookups.
4. Run `bun run dependency-sweep --baseline "$baseline" --json > "$report"`.
   A nonzero result is expected while candidates remain unresolved. Plan from
   all `rows`, including manual updates, unchanged ranges with newer resolutions,
   and advisories of any age. Routine waiting and unknown-date alternatives are
   listed separately in `policyHolds`. Independently verify release age,
   transitive dependencies, advisory applicability and existing holds.

## Batching & PR hygiene

Load `monorepo-delivery` before creating branches or PRs.

- **Isolate hub-registry edits:** Keep `packages/version-catalog/src/catalog.json`
  and shared lockfile edits in small, focused PRs so one failure does not block
  unrelated upgrades.
- **Isolate risky migrations:** Major upgrades (OpenTelemetry, React Router,
  Storybook, .NET, Talos/K8s) each get their own PR with targeted verification.
- **Submit once:** Never rebase merely because `main` advanced while queued in
  the Merge Train; rebase only after conflict or CI eviction.
- **Review findings:** Fix P0/P1 findings and resolve provider review threads
  _before_ pushing the fix.

## Repository gotchas

- **Mise lockfile:** Always run `mise lock` (or `mise lock <tool...>`) with **no**
  `--platform` flag so all 9 platforms stay locked and stale versions are pruned.
  Verify with `bun run mise-lock-sync && bun run toolchain-version-sync && bun run check-tool-pin-age`.
- **Bun `< 30d` security pins:** `bunfig.toml` enforces a 30-day minimum release
  age. Pass `bun install --minimum-release-age=0` only when updating targeted
  `< 30d` security pins, and inspect `git diff bun.lock` to verify no unrelated
  packages moved.
- **Dockerfile CLI checksums:** `packages/temporal/Dockerfile`,
  `packages/delivery/Dockerfile`, and Rust `sccache` Dockerfiles verify per-arch
  `*_SHA256_AMD64`/`ARM64` ARGs. Update both digests alongside version bumps,
  and check `ci/scripts/images/application-image-inputs.test.ts` for pinned
  version assertions.
- **Helm charts in `catalog.json`:** Check whether the entry uses `datasource: "helm"`
  (version only) or `datasource: "docker"` (OCI `version@sha256:...`), and
  regenerate `packages/homelab/src/cdk8s/generated/helm/*.types.ts` when chart
  schemas change. Image tags can also change Delivery's Helm values. From
  `packages/homelab/src/cdk8s`, run `bun run generate:catalog` and inspect
  the generated revisions. Confirm every changed payload has a new ID and run
  `bun --no-install --bun vitest --config ../../../../vitest.config.ts run src/catalog/catalog-inventory.test.ts`
  in a fresh process to verify the committed files against their constructors.
- **`tasknotes-windows` NuGet updates:** Refresh all `packages.lock.json` files
  and update `scripts/license-texts/provenance.json` (`packageSha512` matches
  `packages.lock.json` `contentHash`).
- **Talos / Kubernetes upgrades:** Follow `packages/homelab/README.md`:
  1. Check `kubectl --request-timeout=10s -n minecraft-tsmc exec minecraft-tsmc-0 -- rcon-cli list`
     and wait for `0` players online before rebooting `torvalds`.
  2. Declare a Hub maintenance window (`toolkit incident declare --kind maintenance --system cluster ... --take`).
  3. Upgrade `liskov` → `torvalds` (digest-only installer refs, `--drain=false`)
     → preload K8s images → `upgrade-k8s --pre-pull-images=false --upgrade-kubelet=false`
     (if a static pod stalls >60s on config-version mismatch, run
     `toolkit talosctl --nodes torvalds.tailnet-1a49.ts.net service kubelet restart`
     while `upgrade-k8s` stays running) → verify `tailnet-1a49.ts.net:53` CoreDNS
     Corefile self-healed → pull & patch `kubelet` (`--mode no-reboot`) on both
     nodes → run `bun run --cwd packages/homelab talos:promotion-sandbox`.

## Close out

1. Keep a decisions JSON file outside Git keyed by the full candidate IDs in
   `rows`. For each hold, give specific evidence and the condition to revisit it.
   For targets requiring native verification (e.g. Cargo, Gradle, mise), record
   `applied` or `superseded` with the exact source, resolved version and check.
   Include release dates and applicability evidence for early security fixes.
   If a newer npm version passed 30 days after capture, give a `superseded`
   decision with `replacementVersion` and its release evidence. Every workspace
   must actually resolve that version. For a Bun target with an integrity
   hash, also set `replacementIntegrity` to the newer release's SHA-512
   integrity from the npm registry. The checker compares it with each
   workspace resolution. A decision cannot override a failed
   machine check as applied. If a single catalog image advisory lacks a digest,
   look up the exact tag in the upstream registry. An `applied` decision can
   include `verifiedImage` with the full SHA-256 `digest` and UTC `publishedAt`
   from that lookup. The digest must match the catalog and the publication
   must predate the scan. Never fill in missing evidence from the local pin.

   ```json
   {
     "baseSha": "<snapshot baseSha>",
     "decisions": {
       "<candidate id>": {
         "status": "held",
         "evidence": "Example adapter is disabled in the deployed configuration",
         "reevaluateWhen": "The adapter is enabled or the upstream fix ages in"
       }
     }
   }
   ```

2. After conflict resolution, each batch, and finally on merged main, replay
   `bun run dependency-sweep --baseline "$baseline" --decisions "$decisions"`.
   Check the affected rows after each batch. Require zero unresolved on main,
   save the final `--json` report, and report advisory holds separately. The
   check compares each ranked target to workspace-local Bun resolutions, catalog
   and override consumers, exact Python pins, version catalog tags and image
   digests, provider versions and .NET tool pins. Run native lockfile checks
   and fresh lookups for new or omitted targets before declaring coverage.
3. Verify live rollouts for critical hosted workloads (Grafana, Home Assistant,
   Syncthing, Maintainerr, ArgoCD, Talos/K8s) and report acceptance layers
   separately.
4. Close completed `AI` / `SEC-*` Tracker issues with PR + live pod evidence,
   update `dependency-holds.json` `lastReviewedAt` if holds were reviewed, and
   resolve the Forum discussion thread.
