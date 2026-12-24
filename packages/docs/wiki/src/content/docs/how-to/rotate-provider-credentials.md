---
title: Rotate LLM provider credentials
description: Rotate llm-gateway virtual keys, ADMIN_TOKEN, upstream provider keys, workstation proxy CA bundles, and direct OpenAI, Gemini, or Anthropic federation credentials without an outage.
sidebar:
  order: 17
---

Replace one `llm-gateway` credential, workstation CA bundle, or direct provider
key without interrupting live traffic. For the underlying architecture and
spend-containment layers, see [LLM stack](/explanation/llm-stack/).

Rotate one credential at a time. Keep the previous credential active until its
consumer proves the replacement works, then disable or revoke it.

| Surface                   | Stack / Owner            | Applied by                     | Credential in 1Password                      |
| ------------------------- | ------------------------ | ------------------------------ | -------------------------------------------- |
| `llm-gateway` virtual key | Hub `/llm/policies`      | Operator (API / UI)            | Consumer's `LLM_GATEWAY_API_KEY` field       |
| `llm-gateway` admin token | `llm-gateway` Deployment | Operator (1Password Connect)   | `llm-gateway-admin-token`                    |
| `llm-gateway` CA          | `llm-gateway` Deployment | Operator (1Password Connect)   | `llm-gateway` (`7kw3hhk64c5dwsmzgb2yf6usbi`) |
| OpenAI                    | `openai`                 | Delivery, on an approved plan  | `OPENAI_API_KEY` field                       |
| Google                    | `google`                 | Operator                       | Per-workload item, written by OpenTofu       |
| Anthropic (API key)       | `anthropic`              | Delivery, on an approved plan  | `ANTHROPIC_API_KEY` field                    |
| Anthropic (federation)    | `anthropic-federation`   | Operator (staged for Delivery) | Per-workload ID item, written by OpenTofu    |

Each OpenTofu-managed workload's 1Password target lives in its stack's
`desired-state.json` under
[`packages/homelab/src/tofu/`](https://github.com/shepherdjerred/monorepo/tree/main/packages/homelab/src/tofu).
To change a stack's resources rather than its desired state, see
[Change an OpenTofu stack](/how-to/change-an-opentofu-stack/). Never place a
key in a shell argument, file, command output, or chat, and do not pipe a
template into `op item edit` over `Bun.spawn` stdin (`op` ignores socket-backed
stdin on macOS).

## 1. Rotate an `llm-gateway` virtual key

A workload's first key is not a rotation. Declare it in `packages/llm-policy`
and run `toolkit llm keys reconcile --only <name>`, which also stores the secret
in 1Password. A replacement made with the
steps below has a different name, so `toolkit llm keys plan` lists it as not
declared. Do not run `reconcile --prune` while it is in use.

1. Issue a replacement virtual key with the same `workload`, `owner`, provider
   allowlist, model allowlist, and RPM/TPM limits, using either method:
   - **Hub UI:** Open `https://hub.tailnet-1a49.ts.net/llm/policies`, fill out
     **Create Virtual Key**, and click **Issue Virtual Key**.
   - **Admin API:** Call `POST /admin/v1/keys` with the gateway `ADMIN_TOKEN`
     resolved via 1Password:

     ```bash
     scripts/onepassword/with-service-account.sh op run -- sh -c '
       curl -fsS -X POST https://llm-gateway.tailnet-1a49.ts.net/admin/v1/keys \
         -H "Authorization: Bearer $ADMIN_TOKEN" \
         -H "Content-Type: application/json" \
         -d '\''{"name":"<workload>-<date>","workload":"<workload>","owner":"jerred","allowed_providers":["openai","anthropic"],"allowed_models":[],"rpm_limit":60,"tpm_limit":150000}'\''
     '
     ```

2. Copy the one-time `gw_*` plaintext key immediately into the consumer's
   1Password item as `LLM_GATEWAY_API_KEY` (the gateway stores only its SHA-256
   hash and never displays it again).
3. Recreate any `daily`, `weekly`, or `monthly` spend budgets for the new key
   ID in Hub `/llm/policies` or via `POST /admin/v1/budgets`.
4. Wait for 1Password Connect to refresh the consumer's Kubernetes Secret (or
   update the workstation environment), restart the workload, and confirm a
   live call succeeds under the new key in
   `https://hub.tailnet-1a49.ts.net/llm/traces`.
5. Disable the previous virtual key in Hub `/llm/policies` (**Disable**) or via
   the Admin API:

   ```bash
   scripts/onepassword/with-service-account.sh op run -- sh -c '
     curl -fsS -X POST "https://llm-gateway.tailnet-1a49.ts.net/admin/v1/keys/<old-key-uuid>/toggle" \
       -H "Authorization: Bearer $ADMIN_TOKEN" \
       -H "Content-Type: application/json" \
       -d '\''{"enabled":false}'\''
   '
   ```

## 2. Rotate `llm-gateway` `ADMIN_TOKEN` and upstream keys

Each gateway token has a 1Password item of its own, so a reader never receives
more than its token. The CA's signing key stays in item `llm-gateway`, which only
the `llm-gateway` Deployment mounts.

| Token                               | 1Password item                     | Readers                                 |
| ----------------------------------- | ---------------------------------- | --------------------------------------- |
| `ADMIN_TOKEN`                       | `llm-gateway-admin-token`          | `llm-gateway`, Hub, `agents`, `toolkit` |
| `LLM_GATEWAY_BATCH_RECONCILE_TOKEN` | `llm-gateway-batch-reconciliation` | `llm-gateway`, Temporal                 |
| `LLM_GATEWAY_BILLING_INGEST_TOKEN`  | `llm-gateway-billing-ingest`       | `llm-gateway`                           |

The gateway refuses to start if two of the tokens are equal. Upstream provider
keys come from the dedicated OpenAI, Anthropic, and Groq items
(`packages/homelab/src/cdk8s/src/resources/llm-gateway/index.ts`).

### Rotate `ADMIN_TOKEN`

Admin calls fail with `401` from the gateway's restart until each reader has
restarted. LLM traffic uses virtual keys and is not affected.

1. Generate a high-entropy replacement bearer token and update `ADMIN_TOKEN` in
   1Password item `llm-gateway-admin-token`.
2. Wait for 1Password Connect to sync the Secret in all three namespaces:

   ```bash
   kubectl get onepassworditem -n llm-gateway llm-gateway-llm-gateway-admin-1p
   kubectl get onepassworditem -n alert-dashboard alert-dashboard-hub-llm-gateway-admin-1p
   kubectl get onepassworditem -n agents agents-agents-llm-gateway-admin-1p
   ```

3. Restart the gateway first, then its readers. `toolkit` reads the token from
   1Password on each run:

   ```bash
   kubectl rollout restart deployment/llm-gateway -n llm-gateway
   kubectl rollout status deployment/llm-gateway -n llm-gateway
   kubectl rollout restart deployment/alert-dashboard -n alert-dashboard
   kubectl rollout restart deployment/agents -n agents
   kubectl rollout status deployment/alert-dashboard -n alert-dashboard
   kubectl rollout status deployment/agents -n agents
   ```

4. Open `https://hub.tailnet-1a49.ts.net/llm` and confirm the status chip shows
   **Gateway live**.

### Rotate an upstream provider key on `llm-gateway`

1. Mint a replacement key at the provider using the matching provider procedure
   below (OpenAI, Gemini, Anthropic, or Groq console) and keep the previous key
   active.
2. Update the gateway's upstream 1Password item field (`OPENAI_API_KEY`,
   `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, or Groq's `credential`).
3. Wait for 1Password Connect to refresh the Secret in namespace `llm-gateway`
   and roll the gateway:

   ```bash
   kubectl rollout restart deployment/llm-gateway -n llm-gateway
   kubectl rollout status deployment/llm-gateway -n llm-gateway
   ```

4. Send a test call through `/openai/*`, `/anthropic/*`, `/google/*`, or
   `/groq/*`, confirm HTTP `200` in Hub `/llm/traces`, then revoke the previous
   upstream key.

## 3. Re-sync workstation CA bundles after a gateway CA rotation

When `ca.pem` and `ca-key.pem` in 1Password item `llm-gateway`
(`7kw3hhk64c5dwsmzgb2yf6usbi`) are rotated, every workstation using the `:8080`
forward proxy must refresh `~/.toolkit/llm-gateway/ca.pem` and `ca-bundle.pem`.

1. Include the new public certificate in the gateway rollout change at
   `packages/homelab/src/cdk8s/src/resources/llm-gateway/public-ca.pem` (mounted
   into the Temporal agent worker via
   `packages/homelab/src/cdk8s/src/resources/temporal/workers/agent-worker-llm-proxy.ts`).
   Keep the signing key in the gateway's 1Password item.

2. Confirm the Temporal agent worker's mounted `llm-gateway-public-ca` file has
   synced the new certificate before the gateway serves it, so new durable
   Claude turns do not race kubelet ConfigMap propagation:

   ```bash
   kubectl exec -n temporal deploy/temporal-agent-worker -- openssl x509 -in /etc/llm-gateway-ca/ca.pem -noout -subject -dates -fingerprint
   ```

3. Wait for `deployment/llm-gateway` in namespace `llm-gateway` to finish
   rolling out the new mounted CA volume, verify `/ca.pem` matches the worker's
   fingerprint, and confirm a new durable Claude chat turn succeeds:

   ```bash
   curl -fsS https://llm-gateway.tailnet-1a49.ts.net/ca.pem | openssl x509 -noout -subject -dates -fingerprint
   ```

4. On each workstation (macOS, Linux, or Windows), refresh the local CA bundle
   and verify proxy status:

   ```bash
   toolkit llm proxy sync-ca
   toolkit llm proxy status
   ```

   `sync-ca` fetches `/ca.pem`, validates PEM certificate boundaries, writes
   `~/.toolkit/llm-gateway/ca.pem`, and rebuilds
   `~/.toolkit/llm-gateway/ca-bundle.pem` with the host OS root certificates.

5. Restart any running coding-agent CLI session (`claude`, `codex`, `grok`,
   `agy`, or `muse`) so it loads the refreshed bundle,
   then confirm a new subscription turn appears in Hub `/llm/traces`.

:::caution
Never install `ca.pem` into the OS system or login trust store. Keep trust
scoped to `~/.toolkit/llm-gateway/` via `toolkit llm proxy`.
:::

## 4. Rotate an OpenAI project key

For the OpenAI handoff, write values into 1Password with
[`credential-handoff.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/scripts/tofu/credential-handoff.ts),
which streams the item template over `/dev/fd/3` and verifies an independent
readback without printing values.

1. Add a new `openai_service_accounts` entry for the workload in
   `openai/desired-state.json`, with a new dated name and the same
   `onepassword_targets`. Keep the old entry.
2. Merge. Delivery plans the `tofu-openai` deployment and waits on its saved
   plan. Review that plan and
   [approve it](/how-to/cut-a-homelab-release/#approve-or-reject-an-opentofu-plan)
   before it expires. Delivery then applies the exact approved plan.
3. List the project's API key metadata with an OpenAI Admin API key. Record the
   replacement key's public ID, not its secret value. Add an
   `openai_project_api_key_spend_limits` entry with that ID and the matching
   `project_spend_limit_key`. Keep the previous key's limit entry.
4. Merge and approve the next `tofu-openai` plan. Read back the replacement
   key's spend limit and confirm it matches the project's hard cap before
   handing the key to the workload. The project cap continues to apply while
   the replacement key is being prepared.

   Older Delivery configuration snapshots may omit the key-limit map and plan
   to remove existing key caps. Do not approve such a plan; use a configuration
   that preserves the active key limits.

5. From a clean `main` checkout at the applied commit, preview and apply the
   unit's handoff from `openai_service_account_handoffs` to its target field,
   then confirm `verify` reports `matches` for the vault field. For a key with
   declared endpoint scopes, resolve the approved `OPENAI_ADMIN_KEY` in the
   `op run` environment for apply and verify. The handoff applies the scopes
   before writing the inference key to 1Password.

   ```bash
   scripts/onepassword/with-service-account.sh \
     op run --env-file packages/homelab/src/tofu/service-account.env -- \
     bun packages/homelab/scripts/tofu/credential-handoff.ts openai apply "$(git rev-parse HEAD)" --unit <service-account-key> --dry-run

   scripts/onepassword/with-service-account.sh \
     op run --env-file packages/homelab/src/tofu/service-account.env -- \
     bun packages/homelab/scripts/tofu/credential-handoff.ts openai apply "$(git rev-parse HEAD)" --unit <service-account-key>

   scripts/onepassword/with-service-account.sh \
     op run --env-file packages/homelab/src/tofu/service-account.env -- \
     bun packages/homelab/scripts/tofu/credential-handoff.ts openai verify "$(git rev-parse HEAD)"
   ```

6. Wait for the 1Password Connect operator to refresh the Kubernetes Secret, then
   restart the workload.
7. Confirm a live call succeeds and its project shows usage in the OpenAI
   dashboard. If the scope receipt says `update-acknowledged`, use a read-only
   request outside the allowed endpoints to confirm the provider denies access.
   Check the required operations for the workload before retiring the old key.
   Remove the old service account entry and apply to revoke it. Then remove its
   key-limit entry and apply again. Read back the remaining active keys and
   their limits; removing a limit from an active key clears that cap.

The project's hard spend limit, spend alert, and model allowlist are in the same
file. `openai_project_spend_limits` and `openai_project_spend_alerts`
thresholds are in cents; see the
[OpenTofu README](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/tofu/README.md#openai).

Data sharing is set per project in the OpenAI dashboard, under the project's
data controls. The provider cannot manage it. Enable it only on projects whose
traffic may be shared.

### Move a Temporal workload to its own OpenAI project

1. Add the project's hard cap and alert to the OpenAI desired state. Give its
   service account a dedicated concealed field on the Temporal vault item.
   Refresh the vault snapshot with the empty field present.
2. Add the matching key cap with `service_account_key` set to the managed
   service account entry. OpenTofu resolves the generated key ID during apply.
   Review and approve the saved plan in Delivery.
3. Use the handoff commands above to populate the field. Refresh the vault
   snapshot after `verify` reports `matches`. Confirm the live project and
   key limits before switching the worker's required secret reference.
4. Switch one workload at a time. Check that the next normal run reaches its
   own project and that the provider cost appears in Hub **Ops → AI**. Keep the
   existing shared key through the last cutover and retained worker drain.
   Review the remaining consumers before retiring it.

### Enroll the Herdr naming gateway key

1. Copy the 1Password secret reference for the `LLM_GATEWAY_API_KEY` field in
   `herdr-naming-llm-gateway`.
2. Enroll it under `monorepo-workstation-herdr-naming-llm-gateway-key` on
   each Herdr workstation. Use `scripts/onepassword/enroll-workstation-secret.ps1`
   on Windows or `scripts/onepassword/enroll-workstation-secret.swift` on macOS.
3. Start a managed worktree and check that its naming request appears under
   `herdr-naming` in the gateway traces.

### Move Scout local development to its own OpenAI project

1. Apply the `scout-local` service account and verify the $10 monthly project
   limit and its vault handoff.
2. Copy the secret reference for the
   `credential` field in `openai-local-scout-development`. Use it as
   `OPENAI_API_KEY` in Scout's `dev-web.env.tpl`.
3. Make an inference request from Scout and verify usage in the project before
   retiring the previous credential.

## 5. Mint or rotate a Gemini API key

The `google` stack creates each workload's project, a role-less service
account, and a Gemini API key bound to that account. It writes the key into
the workload's own 1Password item, named by `onepassword_item_title`, as
`GEMINI_API_KEY`. The cluster syncs that item directly.

1. Sign in with your own Google credentials, and name the 1Password account
   whose desktop app authorizes the item write:

   ```bash
   gcloud auth application-default login
   export OP_ACCOUNT=my.1password.com
   ```

2. To rotate, bump the workload's `gemini_key_revision` in
   `google/desired-state.json`. OpenTofu mints the replacement and updates the
   item before it deletes the old key.
3. Apply, supplying the stack's state passphrase from 1Password:

   ```bash
   bun packages/homelab/scripts/tofu/tofu-stack.ts google apply
   ```

4. For each new project or changed limit, find the approved amount in
   `google_gemini_spend_caps`. In AI Studio **Spend**, select the project and
   save the amount under **Monthly spend cap → Edit spend cap**. Reopen the
   setting and verify the saved amount before binding the key to the workload.
   [Gemini project spend caps](https://aistudio.google.com/docs/billing#project-spend-caps)
5. Restart the workload and confirm a Gemini call succeeds.
6. When the apply created a new workload project, let the read-only plan
   account see it:

   ```bash
   for role in roles/viewer roles/serviceusage.apiKeysViewer roles/cloudquotas.viewer; do
     gcloud projects add-iam-policy-binding <project-id> \
       --member=serviceAccount:tofu-plan-reader@sjerred-llm-admin.iam.gserviceaccount.com \
       --role="$role" --condition=None
   done
   ```

If the cap setting is unavailable, leave the key unbound. The OpenTofu budget
sends alerts on gross Gemini API spend at 50%, 80%, and 100% of the declared cap.
Keep the workload's request quotas in place because cap enforcement can lag.

:::caution
Without a GCP organization only a user can create projects, so this stack
always runs with your own credentials. Before the first apply, create the
billing account and the `google_quota_project_id` project by hand, and record
both in `google/desired-state.json`.
:::

## 6. Apply or change an Anthropic federation identity

Federated workloads hold no secret, so there is no key to rotate. Apply the
stack when a workload, rule, service account, or workspace changes.

1. When changing a Kubernetes account, first release the new `serviceAccountName`
   and confirm the calling pods have all rolled over. For Scout, check that the
   backend, gateway, and activity worker in `scout-beta` and `scout-prod` use
   `scout-llm` and still exchange tokens. The existing namespace-wide rules
   accept the new account during the rollout.
2. Merge the change to `anthropic-federation/desired-state.json`. Delivery runs
   `tofu-plan` in `delivery-platform-jobs` using the dedicated RBAC-less
   `delivery-anthropic-federation-admin` ServiceAccount, projects a 600-second
   `https://api.anthropic.com` JWT to
   `/var/run/secrets/anthropic-federation-admin/token`, and exchanges it in
   memory via RFC 7523 for an `org:admin` `ANTHROPIC_AUTH_TOKEN` passed only to
   the `tofu` child process. Per-workload 1Password items are written using the
   isolated machine `OP_SERVICE_ACCOUNT_TOKEN` from
   `anthropic-federation-tofu-credentials`.

3. Review the saved OpenTofu plan in Delivery before approving it. Confirm each
   rule matches only
   `system:serviceaccount:<namespace>:<kubernetes_service_account>` for the
   `https://api.anthropic.com` audience, retains its existing workspace ID, and
   does not replace the `prevent_destroy`-guarded `homelab-talos` issuer. Once
   approved, Delivery applies the exact saved plan and OpenTofu writes each
   workload's organization, rule, service account, and workspace IDs into its
   item, named by `onepassword_item_title`. The cluster syncs them as
   `ANTHROPIC_*` variables with no further commit.

   For emergency local recovery (if Delivery's admin federation rule is broken
   or revoked), mint an interactive `org:admin` token and apply locally with
   `OP_SERVICE_ACCOUNT_TOKEN`:

   ```bash
   ant auth login --scope org:admin
   bun packages/homelab/scripts/tofu/tofu-stack.ts anthropic-federation apply
   ```

4. Confirm the Claude Console workload-identity history shows a new successful
   exchange for each approved account. Confirm the default account and an
   account in the other environment are denied by the rule. A successful
   exchange after the projected token changes verifies that rotation still works.

Set each `monthly_spend_limit_cents` amount on the existing workspace in the
Claude Console before enabling new inference traffic there. Keep
`anthropic_federation_manage_workspace_spend_limits` false while the organization
lacks spend-limit API access. Run the read-only capability probe to check live
status (`api-managed`, `manually-verified`, or `unverified`) without mutating
provider state:

```bash
bun packages/homelab/scripts/tofu/anthropic-spend-limit-probe.ts
```

With verified API access, enabling
`anthropic_federation_manage_workspace_spend_limits` lets OpenTofu adopt the
existing monthly caps by workspace and period. Read the amounts back in the
Console after either method.

:::danger
Never give a federated workload `ANTHROPIC_API_KEY`. It outranks federation, so
the workload would appear healthy on a static key. The runtime refuses to start
in that state, and the architecture check rejects the variable in deployment
manifests.
:::

### Rotate a local Anthropic API key

1. Apply `anthropic/desired-state.json` through Delivery to create the dedicated
   workspace. With `anthropic_manage_spend_limits` false, set the monthly
   organization and workspace caps from desired state in the Claude Console.
   Confirm the saved amounts there before issuing a key. Hermes and the
   developer desktop have separate workspaces.
2. Create a key in the client's workspace in the Claude Console and put it in
   the client's 1Password item. The pinned provider imports key metadata and
   cannot mint credentials. Record the new key ID, status, and vault target in
   `anthropic_api_keys` and apply the reviewed import.
3. Update the client and confirm its next successful request shows usage in the
   intended workspace. Retire the old key once its clients are using the
   replacement. If OpenTofu tracks the old key, mark it archived and remove its
   vault target from desired state.

## 7. Refresh federation after a cluster signing-key rotation

Anthropic trusts the cluster's service-account signing key through an inline
JWKS copy. Rotating the Talos service-account key breaks every federated
workload until that copy is updated.

1. Fetch the new JWKS:

   ```bash
   kubectl get --raw /openid/v1/jwks
   ```

2. Replace `jwks_keys_json` in `anthropic-federation/desired-state.json`. During
   the rotation window, include both the old and new keys so Delivery's
   `delivery-anthropic-federation-admin` exchange and all inference workloads
   keep working seamlessly while the cluster rolls over.
3. Merge and approve the `tofu-anthropic-federation` Delivery plan, then confirm
   exchanges succeed. If the old signing key was already removed before updating
   the inline JWKS (locking out Delivery's admin JWT exchange), fall back to an
   interactive `ant auth login --scope org:admin` token and run
   `bun packages/homelab/scripts/tofu/tofu-stack.ts anthropic-federation apply`
   locally to restore the issuer's JWKS before resuming Delivery runs.
4. Remove the old key after every pod has restarted onto the new signing key.

### Revoke Delivery admin federation

To revoke Delivery's ability to administer Anthropic federation without
impacting inference workloads:

1. Disable or delete the `delivery-anthropic-federation-admin` federation rule
   (or its Anthropic service account) in the Claude Console. Because minted
   tokens are short-lived and never persisted, existing jobs cannot renew.
2. Revoke and rotate the dedicated machine `OP_SERVICE_ACCOUNT_TOKEN` stored on
   `anthropic-federation-tofu-credentials` in 1Password.
3. Keep `anthropic_federation_issuer.cluster` intact (`prevent_destroy = true`)
   so workload inference federation on `homelab-talos` stays unaffected.

## Related

- [LLM stack](/explanation/llm-stack/) — gateway virtual keys, CA constraints,
  and why each provider uses a different credential model.
- [Attribute LLM spend](/how-to/attribute-llm-spend/) — caller attribution,
  billing modes, live and billed spend series, and rotating the billing worker's
  admin keys.
- [Rotate a CI credential](/how-to/rotate-ci-credentials/) — the
  release refiner's `OPENAI_API_KEY` grant.
