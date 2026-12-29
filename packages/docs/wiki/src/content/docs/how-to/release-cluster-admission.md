---
title: Release cluster admission
description: Run an operator-run deployment of cluster-admission/prod, attest each stage, and prove that admission still works.
---

`cluster-admission/prod` renders the cluster's admission policies and
bindings. A broken policy can refuse every Pod, volume claim or Application
change in the cluster, so its environment is `operator-run`. Delivery records
the deployment, the operator performs each stage from outside the cluster, and
Delivery accepts the deployment only after the operator attests all three
stages in order: `apply-safety`, `sync` and `admission-canary`. The stages are
`OPERATOR_RUN_STAGES` in `packages/homelab/src/cdk8s/src/catalog/catalog-targets.ts`.

Delivery's own ArgoCD account only reads `cluster-admission`, and people's
ArgoCD logins are read-only after the lock-down. The operator tool's
`operator-run` ArgoCD account applies and syncs it; its grants are in
[`delivery-rbac.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/argo-applications/platform/delivery-rbac.ts).
OpenTofu issues its token into the 1Password item
`delivery-argocd-operator-run-token`, which only operators read
(the `argocd` stack in
[`homelab-cdktn/src/stacks`](https://github.com/shepherdjerred/monorepo/tree/main/packages/homelab-cdktn/src/stacks)).
The [source policy](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/argocd-application-admission.ts)
refuses Application source writes from anyone but ArgoCD itself, so every
change below goes through the ArgoCD API.

You need:

- cluster-admin `kubectl` access to the homelab;
- `toolkit`, `argocd`, `jq` and `uuidgen` on your path;
- the 1Password service-account wrapper `scripts/onepassword/with-service-account.sh`,
  run from the repository root.

`toolkit deploy attest --machine` uses the attestor credential
`DELIVERY_ATTEST_TOKEN`, which Delivery's executor never holds
(`packages/toolkit/src/commands/deploy/model.ts`). Never print a
token; the commands below pass only 1Password references.

## 1. Start the deployment

Request the set revision. Delivery creates an `operator-run` deployment in
`queued` status and prints its `id`.

```bash
toolkit deploy start cluster-admission/prod <SET_REVISION_ID>
```

Read the chart revision the deployment selected, confirm the remaining stages in
`pendingAttestationStages`, and name the token reference the next stages use:

```bash
DEPLOYMENT_ID='<DEPLOYMENT_ID>'
CHART_VERSION="$(toolkit deploy status "$DEPLOYMENT_ID" --json \
  | jq -r '.versionSet.components["chart:cluster-admission"].version')"
OPERATOR_RUN_TOKEN='op://v64ocnykdqju4ui6j6pua56xw4/delivery-argocd-operator-run-token/tokens/ARGOCD_TOKEN'
```

`CHART_VERSION` must print as a chart version such as `2.0.0-1012345`; stop if
it is empty.

### Run the ArgoCD stages from Windows

Enroll the existing operator-run token in the Windows CurrentUser DPAPI store
once, from an authorized interactive PowerShell session. The same workstation
credential can be enrolled on macOS using
`scripts/onepassword/enroll-workstation-secret.swift` with `--service` and `--ref`.

```powershell
pwsh scripts/onepassword/enroll-workstation-secret.ps1 -Service monorepo-workstation-argocd-operator-run-token -Ref 'op://v64ocnykdqju4ui6j6pua56xw4/delivery-argocd-operator-run-token/tokens/ARGOCD_TOKEN'
```

Use these commands in the order of the stages below, with the chart version
from the deployment. Attest `apply-safety` only after the first command
succeeds, then run the revision update and guarded sync. Attest `sync` only
after the last command succeeds. The wrapper passes the operator token to the
child through its environment and invokes the same ArgoCD commands as the
POSIX examples below.

```powershell
$DeploymentId = '<DEPLOYMENT_ID>'
$ChartVersion = (toolkit deploy status $DeploymentId --json | ConvertFrom-Json).versionSet.components.'chart:cluster-admission'.version
if ([string]::IsNullOrWhiteSpace($ChartVersion)) { throw 'Deployment has no cluster-admission chart version' }
toolkit run --env ARGOCD_OPERATOR_RUN_TOKEN -- bun packages/homelab/scripts/argocd/operator-run.ts assert-apply-safe cluster-admission $ChartVersion
# Record the apply-safety attestation before continuing.
toolkit run --env ARGOCD_OPERATOR_RUN_TOKEN -- bun packages/homelab/scripts/argocd/operator-run.ts set-revision cluster-admission $ChartVersion
$RequestId = [guid]::NewGuid().ToString()
toolkit run --env ARGOCD_OPERATOR_RUN_TOKEN -- bun packages/homelab/scripts/argocd/operator-run.ts sync-managed cluster-admission $ChartVersion $RequestId
```

:::note
Delivery records stage attestations only after `delivery-dispatch` claims
`cluster-admission/prod` and moves the deployment to `running`. `toolkit deploy attest`
waits up to `--timeout` (default 120 seconds) while the deployment is `queued`.
If a running self-hosted barrier deployment (`temporal/prod`, `delivery`,
`delivery-control-plane` or `argocd`) holds dispatch longer, wait for it to
settle first or pass a larger `--timeout`.
:::

## 2. Attest `apply-safety`

Run the same managed-resources analysis a Delivery sync runs before it
applies
([`argocd.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/scripts/argocd/argocd.ts),
`assert-apply-safe`). It fails on an immutable-field change or a destructive
change to a policy or binding:

```bash
ARGOCD_TOKEN="$OPERATOR_RUN_TOKEN" scripts/onepassword/with-service-account.sh \
  op run -- bun packages/homelab/scripts/argocd/argocd.ts assert-apply-safe \
  cluster-admission --revision "$CHART_VERSION"
```

If it passes, record what you ran:

```bash
cat > apply-safety.json <<EOF
[{"kind": "attestation", "summary": "assert-apply-safe cluster-admission --revision $CHART_VERSION found no immutable-field or destructive change"}]
EOF
toolkit deploy attest "$DEPLOYMENT_ID" --stage apply-safety \
  --evidence apply-safety.json --machine
```

## 3. Attest `sync`

Point the Application at the selected revision, then sync it to exactly that
revision and wait until it is Synced and Healthy:

```bash
ARGOCD_AUTH_TOKEN="$OPERATOR_RUN_TOKEN" ARGOCD_SERVER=argocd.tailnet-1a49.ts.net \
  scripts/onepassword/with-service-account.sh op run -- \
  argocd app set cluster-admission --revision "$CHART_VERSION" --grpc-web
REQUEST_ID="$(uuidgen | tr '[:upper:]' '[:lower:]')"
ARGOCD_TOKEN="$OPERATOR_RUN_TOKEN" scripts/onepassword/with-service-account.sh \
  op run -- bun packages/homelab/scripts/argocd/argocd.ts sync-managed \
  cluster-admission --revision "$CHART_VERSION" --request-id "$REQUEST_ID"
```

`sync-managed` repeats the apply-safety analysis and fails unless the sync
finishes. Then attest it:

```bash
cat > sync.json <<EOF
[{"kind": "attestation", "summary": "sync-managed cluster-admission --revision $CHART_VERSION finished Synced and Healthy (request $REQUEST_ID)"}]
EOF
toolkit deploy attest "$DEPLOYMENT_ID" --stage sync --evidence sync.json --machine
```

## 4. Attest `admission-canary`

The canary proves that admission still works after the change
([model T7](https://github.com/shepherdjerred/monorepo/blob/main/packages/delivery/docs/model.md)). It uses server-side dry runs,
so the API server runs every admission policy and nothing is created.

A Pod is admitted. The command prints
`pod/delivery-admission-canary created (server dry run)`:

```bash
kubectl --namespace default run delivery-admission-canary \
  --image=registry.k8s.io/pause:3.10 --restart=Never --dry-run=server \
  --overrides='{"apiVersion":"v1","spec":{"securityContext":{"runAsNonRoot":true,"runAsUser":65535,"seccompProfile":{"type":"RuntimeDefault"}},"containers":[{"name":"delivery-admission-canary","image":"registry.k8s.io/pause:3.10","securityContext":{"allowPrivilegeEscalation":false,"capabilities":{"drop":["ALL"]}}}]}}'
```

A classified volume claim is admitted and labelled by the
[backup policy](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/pvc-backup-admission.ts).
A CI workspace claim is excluded from backup by its class, so the output shows
`"velero.io/backup":"disabled"` and `"velero.io/exclude-from-backup":"true"`:

```bash
kubectl create --dry-run=server -o jsonpath='{.metadata.labels}' -f - <<'EOF'
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: delivery-admission-canary
  namespace: woodpecker-ci
spec:
  accessModes: [ReadWriteOnce]
  storageClassName: ci-workspace
  resources:
    requests:
      storage: 1Gi
EOF
```

An unclassified claim is still refused, so the backup policy is in force. The
command fails with
`PVC is absent from the explicit backup policy; classify it before creation or update`:

```bash
kubectl create --dry-run=server -f - <<'EOF'
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: delivery-admission-canary
  namespace: default
spec:
  accessModes: [ReadWriteOnce]
  resources:
    requests:
      storage: 1Gi
EOF
```

An Application sync-options update is admitted, and the
[sync-options policy](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/argocd-application-admission.ts)
merges the Application's declared sync options into the requested sync. The output
lists `Validate=false` followed by `cluster-platform`'s declared options
(`CreateNamespace=true`, `ServerSideApply=true`,
`RespectIgnoreDifferences=true`):

```bash
kubectl --namespace argocd patch application cluster-platform --type merge \
  --dry-run=server -o jsonpath='{.operation.sync.syncOptions}' \
  -p '{"operation":{"sync":{"syncOptions":["Validate=false"]}}}'
```

If all four behave as described, attest the canary:

```bash
cat > admission-canary.json <<EOF
[{"kind": "attestation", "summary": "Server dry runs after cluster-admission $CHART_VERSION: canary Pod admitted; CI workspace claim admitted with the disabled backup labels; unclassified claim refused by the backup policy; cluster-platform sync options merged by the sync-options policy"}]
EOF
toolkit deploy attest "$DEPLOYMENT_ID" --stage admission-canary \
  --evidence admission-canary.json --machine
toolkit deploy wait "$DEPLOYMENT_ID"
```

`toolkit deploy wait` returns once Delivery accepts the deployment.

## If a stage fails

Do not attest a stage that failed. Cancel the deployment with
`toolkit deploy cancel "$DEPLOYMENT_ID"`. If `sync` already applied, repeat
step 3 with the previously accepted chart revision, which
`toolkit deploy candidates cluster-admission/prod` lists. If a policy now
refuses ArgoCD's own writes, follow
[Regain write access to ArgoCD](/how-to/regain-write-access-to-argocd/): its
step 3 lifts the binding that guards Application sources.

## Related

- [Regain write access to ArgoCD](/how-to/regain-write-access-to-argocd/)
- [Set the ArgoCD operator password](/how-to/set-the-argocd-operator-password/)
