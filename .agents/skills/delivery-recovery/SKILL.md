---
name: delivery-recovery
description: Unstick Delivery when deployments stop dispatching — a recovery-required or stalled deployment, a held dispatch barrier, a stale recovery intent, a refused preflight, or an operator-run data-layer or OpenTofu release. Use for DeliveryRecoveryRequired, DeliveryQueueStalled or DeliveryRecoveryIntentsPending, or when releases stay queued.
---

# Delivery recovery

Delivery settles most failures itself. An agent acts only on what it could
not settle, through supported commands, and never by editing `delivery_db`.
Load `homelab-operations` for cluster access and `monorepo-delivery` for any
code fix. Use the toolkit built from current main
(`bun packages/toolkit/src/index.ts …`) when the installed binary predates a
command below.

## 1. Find what is held

Run `toolkit incident check --system delivery --json` before changing recovery
or dispatch state and follow `incident-response`: change state only as the
`delivery` incident's commander (`take` is mandatory when you caused it), link
deployments and PRs, and resolve with Delivery evidence. Delivery alerts open
the incident automatically. Check `toolkit forum list --all --json` for older
interventions; expiry never restores state.

```bash
toolkit deploy list --status running --json
toolkit deploy approvals --json
toolkit deploy recovery --pending --json
```

- A self-hosted service (`delivery`, `delivery-control-plane`, `temporal`,
  `argocd`) that is `running` or `recoveryRequired` holds the global dispatch
  barrier: every other claim answers `BUSY`.
- Each dispatch tick opens an intent itself for a recovery-required
  deployment with no pending one (`requestedBy: delivery/auto-recovery`) and
  settles `argo` intents its reader proves, compound recipes made only of
  Applications included. A failed intent is reopened as
  `auto-<ID>-<N>` five minutes after it finished, up to five automatic
  intents, so a transient failure such as a Kubernetes API restart clears
  itself. Wait for that before acting. Act yourself when the fifth automatic
  intent failed, the deployment is a content target, or an `argo` intent
  stays pending across ticks (its reader refuses; section 2 says why).

## 2. Learn why it failed

1. Read the deployment and its stages:
   `toolkit deploy status <DEPLOYMENT_ID> --json`. Stage evidence carries the
   refusal text of guarded Argo commands and failed read-only Jobs.
2. Read the Workflow:
   `toolkit temporal workflow show -w delivery/<DEPLOYMENT_ID> -o json`, then
   the failed Activity's message and stack.
3. Reproduce a refused apply-safety preflight read-only with the workstation
   ArgoCD token (`bun packages/homelab/scripts/argocd/argocd.ts assert-apply-safe <APP> --revision <CHART_VERSION>`);
   for "still co-owns", see `how-to/clear-a-stale-field-manager.md`.
4. A worker sync that failed with `exceeded its progress deadline` is usually
   capacity: look for a Pending `*-wf-retained-*` pod in the Application's
   namespace and `Insufficient cpu` on torvalds. The worker reader then
   refuses, because it needs a Healthy Application with a Succeeded sync.
   Free capacity with `toolkit deploy workers retire <ENV> <WORKER_ID>` for
   Temporal-`drained`, non-current hosts of another environment (Scout beta
   first), one at a time. If the failed deployment still holds the lock that
   retirement needs, it is a section 5 case.

Fix a defective check or chart in source first (a false positive must not be
worked around), then settle the deployment.

When a platform recovery inspection keeps failing for a reason already fixed on
main, the running worker still builds Jobs from old source (AI-598). Pause
`delivery-dispatch`, then run `platform-delivery-recovery.ts --action inspect`
(`packages/temporal/README.md`) from a fixed checkout (macOS may hit AI-320).

## 3. Settle it with its own reader

A stopped tofu plan, approve step or `players-offline`/`stream-idle` gate holds
nothing (D5). Never release a lock by hand: each reader proves its target (I2).

| Deployment                                | Command (admin `--machine` credential)                                                                                                                                                                                                                                     |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Worker rollout (temporal, scout)          | `toolkit deploy workers recover <ID> --machine --expected-generation <N> --reason "<why>"`. It also proves a written but never-synced Application body (also when the sync step was recorded but no operation reached Argo), and an owned sync that failed before routing. |
| Ordinary Application with a recorded sync | `toolkit deploy recover <ID> --expected-generation <N> --operation-id <ARGO_OPERATION_UUID> --reason "<why>" --machine`                                                                                                                                                    |
| OpenTofu or platform                      | `toolkit deploy platform recover <ID> --machine --expected-generation <N> --reason "<why>"`                                                                                                                                                                                |
| Static site or Forum                      | `toolkit deploy sites recover` or `toolkit deploy forum recover`, as the release how-to describes                                                                                                                                                                          |

Read `<N>` from `environment.generation`. The Argo operation UUID is the
`ci.sjer.red/operation-id` entry of the Application's
`status.operationState.operation.info`. For a compound recipe made only of
Applications, pass any one of its Applications' UUIDs; the reader still
proves every sub-recipe's recorded sync on its own Application. While an
automatic `argo` intent is pending, a new manual intent conflicts with it:
settle that intent instead by passing its request id,
`--request-id auto-<ID>` (or `auto-<ID>-<N>`), to the same command.

After settlement the environment stays blocked until a newer automatic
release or an operator start: `toolkit deploy start <ENV> <VERSION_ID> --machine`.

## 4. Close a stale intent

An intent whose deployment already ended without needing recovery:

```bash
toolkit deploy recovery <INTENT_ID> --abandon --reason "<why nothing needs it>" --machine
```

The server refuses while the deployment needs recovery, a producer barrier is
unrestored, or a recovery Workflow owns the intent.

## 5. When no reader applies

Stop and file a Tracker `AI` issue (search first; see
`tracker-work-management`) naming the deployment, its stages and the refused
command. Report it to Jerred; a database change needs his explicit approval
for that deployment and an `Audit` row recording the evidence.

The `argo` reader settles the deployment's own never-synced apply-safety body.
Any other stale written body on a non-worker Application needs the break-glass
in `packages/docs/wiki/src/content/docs/how-to/regain-write-access-to-argocd.md`:
restore `spec.source` to the latest `status.history` source via the ArgoCD
API, return to read-only, and audit `environment.break_glass`.

## 6. Operator-run releases

`delivery-data`, `temporal-data` and `cluster-admission` are `operator-run`:
after `toolkit deploy start`, `delivery-dispatch` claims the target once any
self-hosted barrier clears (`toolkit deploy attest` waits up to `--timeout`
while `queued`), and an operator attests each stage in `pendingAttestationStages`
in order. Follow `packages/docs/wiki/src/content/docs/how-to/release-cluster-admission.md`;
for the data layers, substitute the Application name and skip `admission-canary`.

The checked sequence, with the `operator-run` ArgoCD account (1Password item
`delivery-argocd-operator-run-token`, read through
`scripts/onepassword/with-service-account.sh`):

1. `argocd.ts assert-apply-safe <APP> --revision <CHART_VERSION>` before any
   mutation; attest `apply-safety` only if it passes.
2. `argocd app set <APP> --revision <CHART_VERSION>`, then
   `argocd.ts sync-managed <APP> --revision <CHART_VERSION> --request-id <UUID>`,
   which repeats the analysis and fails unless the sync finishes; then attest
   `sync`.
3. `cluster-admission` only: run the how-to's admission dry runs and attest
   `admission-canary`.
4. `toolkit deploy wait <DEPLOYMENT_ID>`.

Never sync with plain `argocd app sync`, and never attest a stage you did not
run or that failed; cancel the deployment instead.

A data-layer sync restarts its single PostgreSQL pod; Delivery or Temporal
drops for about 15 seconds. Diff the chart tarballs first.

The operator-only OpenTofu stacks need their owners' credentials (Backblaze
master key, `OP_ACCOUNT` desktop approval, stack passphrases, Google ADC,
Docker login, router login): plan with
`bun packages/homelab/scripts/tofu/tofu-stack.ts <stack> plan` and apply only
after Jerred approves the plan. Agents plan `backblaze` and `google` through
the read-only `tofu-reader` account and `<stack>-plan.env`, as
`packages/homelab/src/tofu/README.md` describes.

## Human-only

Production approvals, a saved-plan approval, the break-glass decision, and
the OpenTofu operator credentials. Everything else in this skill an agent runs
end to end, then verifies the queue drained and reports what it settled.
