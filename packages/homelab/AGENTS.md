# Homelab constraints

This package is the declarative owner of the production homelab. It contains
Talos machine configuration, CDK8s charts, Helm types, OpenTofu stacks, and
release tooling. The wiki explains topology and operator workflows; load a
homelab repository skill before changing or operating it.

## Ownership

- `torvalds` is the production/control-plane node; `liskov` is the dedicated CI
  worker. Keep production and CI resource policy distinct.
- Every hosted first-party workload uses a repo-owned namespace/chart and
  ArgoCD Application. Reuse the established deployment, ingress, storage,
  observability, and LinuxServer helpers.
- Start a new hosted service with `bun scripts/misc/new-service.ts`; it
  scaffolds a prepared service that deploys nothing. Activation is a separate
  change. `bun run check-service-registration` lists what a registration lacks.
  The wiki how-to "Add a hosted service" has both procedures.
- Recurring work belongs in Temporal. Kubernetes CronJobs are prohibited.
- Upstream and toolchain versions come from the language-neutral catalog.
  First-party workload selections and retained worker pools come from Delivery
  PostgreSQL; chart publication freezes original image artifacts for dependencies.
  A chart bump that changes a
  Helm generator input must regenerate and commit the matching types.
- OpenTofu owns external control planes and remote state. Inspect the owning
  stack before changing a provider dashboard or API directly.
- A stack with a `src/tofu/<stack>/main.tf.json` is synthesized from
  `packages/homelab-cdktn`. Edit the TypeScript there, run
  `bun run --cwd packages/homelab-cdktn synth`, and commit the regenerated
  file; never edit it by hand. A construct id is a resource address, so a
  rename needs a `moved` block. Follow `packages/homelab-cdktn/README.md`.

## Secrets and network

Secrets are required and fail fast. Add the semantic field to the owning
1Password item, refresh the committed vault snapshot, declare the exact
per-step grant when needed, and reference it only in the intended workload.
CI steps use the tokenless service account and explicit `secretKeyRef`
entries on `container-0`; no `envFrom`, optional refs, or sidecar credentials.

For the homelab vault, use the repository-root
`scripts/onepassword/with-service-account.sh` to run 1Password commands without desktop prompts after the one-time Keychain
enrollment described in `src/tofu/README.md`. Do not probe with a bare `op`
command. The `cf` wrapper uses an environment token; test with
`cf auth whoami` or a read-only call. Do not confuse a 403 with failed login.

DNS and public exposure follow the existing Tailscale and Cloudflare paths.
The local `cf` workflow is read-only for DNS; declarative changes remain in
OpenTofu.

## Release and destructive work

Root ArgoCD sync/prune uses `packages/homelab/scripts/argocd/argocd.ts release-root` with an exact
rendered revision, release inventory, request UUID, operation ownership, child
preflight, wave restoration, and lifecycle annotations/finalizers. Do not
replace it with manual root sync logic or classify pruning from status alone.

Immutable-field preflight evaluates the revision being applied and respects
only declared, effective `jsonPointers`. Unknown selectors or operation fields
fail closed.

Talos and Kubernetes version changes are source and live operations in the
same delivery. Pair catalog, installer, bootstrap and associated client pins
with the corresponding live upgrade; never merge a pin-only update or report
the upgrade complete without verifying the running versions on every node.
Read the live versions before selecting targets, follow the supported upgrade
path through required intermediate releases, and do not advance the next pin
while the previous live upgrade is incomplete. ArgoCD does not upgrade the
Talos OS or Kubernetes control plane. Use the existing upgrade procedure in
`README.md` and record per-node versions, health checks and observed disruption
in the PR. If live execution is blocked, keep the pin change unmerged and
record the blocker.

Storage deletion, backup-data cleanup, state surgery, and resource replacement
are destructive. Produce and review the exact candidate set first, then use the
existing revalidation workflow. A successful backup is not restore proof.
The one automated exception is the Velero plugin's expiry sweep
(`images/velero-plugin/zfs_gc.go`): its candidate rule is the reviewed,
tested artifact, it acts only on Velero's own TTL or explicit deletions, and it
fails closed on any unresolved ancestry. Changing that rule needs the same
review as a manual candidate set.

## Verification

Use package scripts rather than ad-hoc tool invocations:

```bash
bun run build
bun run typecheck
bun run test
bun run lint
bun run --cwd src/cdk8s check:1password
bun run check:kubeconform
bun run check:kube-linter
bun run check:trivy-misconfig
```

Some checks need network schemas or authorized local credentials. State those
separately. Source, CI, artifact, ArgoCD, and live health remain distinct.
