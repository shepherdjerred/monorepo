---
title: Rotate LLM provider credentials
description: Mint, hand off, and cap one workload's OpenAI key, Gemini key, or Anthropic federation identity, and refresh federation when the cluster signing key changes.
sidebar:
  order: 17
---

Every workload and environment has its own provider credential and its own
provider-side spend cap. This guide replaces one of them without an outage. For
why the three providers differ, see [LLM stack](/explanation/llm-stack/).

Rotate one workload at a time. Keep the previous credential active until its
consumer proves the replacement works, then revoke it.

| Provider  | Stack                  | Applied by                    | Credential in 1Password                   |
| --------- | ---------------------- | ----------------------------- | ----------------------------------------- |
| OpenAI    | `openai`               | Delivery, on an approved plan | `OPENAI_API_KEY` field                    |
| Google    | `google`               | Operator                      | Per-workload item, written by OpenTofu    |
| Anthropic | `anthropic-federation` | Operator                      | Per-workload ID item, written by OpenTofu |

Each workload's 1Password target is in its stack's `desired-state.json` under
[`packages/homelab/src/tofu/`](https://github.com/shepherdjerred/monorepo/tree/main/packages/homelab/src/tofu).
The stack runner injects that file as variables, so the edits below need no
re-synthesis. To change a stack's resources instead, see
[Change an OpenTofu stack](/how-to/change-an-opentofu-stack/).
For the OpenAI handoff, write values into 1Password with
[`credential-handoff.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/scripts/tofu/credential-handoff.ts),
which streams the item template over `/dev/fd/3` and checks an independent
readback without printing values. Never place a key in a shell argument, file,
command output, or chat, and do not pipe a template into `op item edit` over
`Bun.spawn` stdin (`op` ignores socket-backed stdin on macOS).

## 1. Rotate an OpenAI project key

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
   then confirm `verify` reports `matches`:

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
   dashboard. Remove the old service account entry and apply to revoke it. Then
   remove its key-limit entry and apply again. Read back the remaining active
   keys and their limits; removing a limit from an active key clears that cap.

The project's hard spend limit, spend alert, and model allowlist are in the same
file. `openai_project_spend_limits` and `openai_project_spend_alerts`
thresholds are in cents; see the
[OpenTofu README](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/tofu/README.md#openai).

Data sharing is set per project in the OpenAI dashboard, under the project's
data controls. The provider cannot manage it. Enable it only on projects whose
traffic may be shared.

## 2. Mint or rotate a Gemini API key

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

4. Restart the workload and confirm a Gemini call succeeds.
5. When the apply created a new workload project, let the read-only plan
   account see it:

   ```bash
   for role in roles/viewer roles/serviceusage.apiKeysViewer roles/cloudquotas.viewer; do
     gcloud projects add-iam-policy-binding <project-id> \
       --member=serviceAccount:tofu-plan-reader@sjerred-llm-admin.iam.gserviceaccount.com \
       --role="$role" --condition=None
   done
   ```

The apply prints `google_gemini_spend_caps`. Set each project's spend cap in
Google AI Studio, under the project's billing settings, to
`ai_studio_spend_cap_usd`. The cap has no API. The `google_billing_budget` in
the stack only sends alerts.

:::caution
Without a GCP organization only a user can create projects, so this stack
always runs with your own credentials. Before the first apply, create the
billing account and the `google_quota_project_id` project by hand, and record
both in `google/desired-state.json`.
:::

## 3. Apply or change an Anthropic federation identity

Federated workloads hold no secret, so there is no key to rotate. Apply the
stack when a workload, rule, service account, or workspace changes.

1. Authenticate with an organization-admin OAuth token. The federation admin
   endpoints reject API keys:

   ```bash
   ant auth login --scope org:admin
   export OP_ACCOUNT=my.1password.com
   ```

   Supply that token as `ANTHROPIC_AUTH_TOKEN`, with `ANTHROPIC_ADMIN_API_KEY`
   and the stack's state passphrase from 1Password.

2. Edit `anthropic-federation/desired-state.json` and apply:

   ```bash
   bun packages/homelab/scripts/tofu/tofu-stack.ts anthropic-federation apply
   ```

   OpenTofu writes each workload's organization, rule, service account, and
   workspace IDs into its item, named by `onepassword_item_title`. The cluster
   syncs them as `ANTHROPIC_*` variables with no further commit.

3. Restart the workload. Check the Claude Console's workload-identity history
   for successful exchanges, and watch at least three token rotations, about 30
   minutes, for `jti_reused` failures.

Workspace spend limits are Console-only. Set them in the Claude Console under
each workspace's limits.

:::danger
Never give a federated workload `ANTHROPIC_API_KEY`. It outranks federation, so
the workload would appear healthy on a static key. The runtime refuses to start
in that state, and the architecture check rejects the variable in deployment
manifests.
:::

## 4. Refresh federation after a cluster signing-key rotation

Anthropic trusts the cluster's service-account signing key through an inline
JWKS copy. Rotating the Talos service-account key breaks every federated
workload until that copy is updated.

1. Fetch the new JWKS:

   ```bash
   kubectl get --raw /openid/v1/jwks
   ```

2. Replace `jwks_keys_json` in `anthropic-federation/desired-state.json`. During
   the rotation window, include both the old and new keys.
3. Apply the stack as in step 3, then confirm exchanges succeed.
4. Remove the old key after every pod has restarted onto the new signing key.

## Related

- [LLM stack](/explanation/llm-stack/) — why each provider uses a different
  credential model.
- [Attribute LLM spend](/how-to/attribute-llm-spend/) — the live and billed
  spend series, and rotating the billing worker's admin keys.
- [Rotate a CI credential](/how-to/rotate-ci-credentials/) — the
  release refiner's `OPENAI_API_KEY` grant.
