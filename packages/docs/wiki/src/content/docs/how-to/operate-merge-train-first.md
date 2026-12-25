---
title: Operate Merge-Train-First
description: Inspect, enable, override per PR, and roll back Merge-Train-First across Hub Merge Queue and Woodpecker feature flags in under a minute.
---

Enable or roll back Merge-Train-First through managed feature flags
without touching GitHub rulesets during an incident.

[Why verification runs on the merge train](/explanation/ci-pipeline-shape/#why-verification-runs-on-the-merge-train)
explains the architecture and the three-ruleset split (`main`, `merge-writer`,
and `merge-train-refs`). Run these commands with the authenticated `toolkit
flags` and `toolkit merge` connections described in
[Operate feature flags and check the inventory](/how-to/check-flag-inventory/).

## Flags controlling Merge-Train-First

All four keys are declared in
[`managed-flag-inventory.json`](packages/feature-flags/src/managed-flag-inventory.json),
and `merge-train-settings` is validated against `MergeTrainSettingsSchema` in
[`flag-value-settings.ts`](packages/feature-flags/src/flag-value-settings.ts).

| Flag                                   | Deployment             | Type           | Effect                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------------------------- | ---------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `merge-train-enabled`                  | `alert-dashboard/prod` | boolean        | Enables autonomous Merge Train coalescing, `merge-train/*` assembly, speculative overlap, and sequential landing in Hub.                                                                                                                                                                                                                                                  |
| `merge-train-settings`                 | `alert-dashboard/prod` | variant (JSON) | Tunes `coalesceWindowSeconds` (`0–600`), `maxBatchSize` (`2–30`, default `6`), `maxPrsPerTrain` (`2–30`, default `15`), `speculativeOverlap`, `trainFirst` (`true` skips per-PR CI wait during preflight), and `maxParallelTrains` (`1` or `2`, default `1`). Set `2` only after Hub, Flags and the merge worker that support it are live; an older worker stops merging. |
| `merge-train-eject-enabled`            | `alert-dashboard/prod` | boolean        | Takes only the PR that `train-gates` names out of a failed train instead of splitting it. Turn it on only after Hub, the merge worker and the CI config extension that support it are live; an older worker stops merging.                                                                                                                                                |
| `woodpecker-merge-train-first-enabled` | `woodpecker/prod`      | boolean        | Skips standalone heavy per-PR `verify` for trusted ready PRs so full CI runs once per coalesced train on `merge-train/*`. Drafts keep `draft-preflight`.                                                                                                                                                                                                                  |

## 1. Inspect live flag state and active trains

```bash
toolkit flags get alert-dashboard/prod merge-train-enabled --json
toolkit flags get alert-dashboard/prod merge-train-settings --json
toolkit flags get woodpecker/prod woodpecker-merge-train-first-enabled --json
toolkit merge trains --json
toolkit merge list --needs-action --json
```

Record the `.revision` returned for `alert-dashboard/prod` and
`woodpecker/prod`; every `toolkit flags apply` binds `expectedRevision`.

## 2. Enable Merge-Train-First

Confirm the GitHub OpenTofu stack has already removed
`ci/woodpecker/pr/ci-complete` from `main` while keeping `merge-writer` and
`merge-train-refs` active
([`github.ts`](packages/homelab-cdktn/src/stacks/github.ts)), then enable Hub
before Woodpecker so Hub is ready to verify trains before standalone PR
`verify` turns off.

1. Enable trains and `trainFirst` in `alert-dashboard/prod` (replace `0` with
   the current `alert-dashboard/prod` revision):

   ```bash
   cat > merge-train-enable.json <<'JSON'
   {
     "deployment": "alert-dashboard/prod",
     "expectedRevision": 0,
     "flags": [
       { "key": "merge-train-enabled", "type": "boolean", "default": true },
       {
         "key": "merge-train-settings",
         "type": "variant",
         "value": "{\"coalesceWindowSeconds\":60,\"maxBatchSize\":8,\"maxPrsPerTrain\":15,\"speculativeOverlap\":true,\"trainFirst\":true}"
       }
     ]
   }
   JSON
   toolkit flags apply --file merge-train-enable.json
   ```

2. Turn on `woodpecker-merge-train-first-enabled` in `woodpecker/prod` (replace
   `0` with the current `woodpecker/prod` revision):

   ```bash
   cat > woodpecker-mtf-enable.json <<'JSON'
   {
     "deployment": "woodpecker/prod",
     "expectedRevision": 0,
     "flags": [
       { "key": "woodpecker-merge-train-first-enabled", "type": "boolean", "default": true }
     ]
   }
   JSON
   toolkit flags apply --file woodpecker-mtf-enable.json
   ```

3. Verify the next ready pull request runs only fast pre-queue gates
   (`ci/merge-conflict` and `ci/code-review`) and joins a train when landed:

   ```bash
   toolkit merge trains --json
   ```

## 3. Run standalone PR verification on demand

When you need full Woodpecker verification on a single pull request before
queueing it, set `CI_FULL_PR_VERIFY=1` for that run. That overrides
`woodpecker-merge-train-first-enabled` for one pipeline without flipping the
global flag.

If a train stays `unknown` because GitHub never confirmed a merge, close the
pull request its reason names to release `main`, then reopen and resubmit it.

## 4. Roll back Merge-Train-First in under a minute

Reverse the order: restore Woodpecker's standalone PR verification first, then
switch Hub back out of `trainFirst` (or disable trains altogether). You can use
either the Flags UI (`https://flags.tailnet-1a49.ts.net`) or `toolkit flags`.

1. Turn off `woodpecker-merge-train-first-enabled` in `woodpecker/prod`:

   ```bash
   rev="$(toolkit flags get woodpecker/prod woodpecker-merge-train-first-enabled --json | jq -r '.revision')"
   cat > woodpecker-mtf-rollback.json <<JSON
   {
     "deployment": "woodpecker/prod",
     "expectedRevision": ${rev},
     "flags": [
       { "key": "woodpecker-merge-train-first-enabled", "type": "boolean", "default": false }
     ]
   }
   JSON
   toolkit flags apply --file woodpecker-mtf-rollback.json
   ```

   Woodpecker immediately resumes full per-PR verification and
   `ci/woodpecker/pr/ci-complete` on subsequent PR events.

2. Disable `trainFirst` in `alert-dashboard/prod` (keep `merge-train-enabled:
   true` to retain standard merge trains with per-PR CI, or set it to `false`
   to fall back completely to single-batch serial merging):

   ```bash
   rev="$(toolkit flags get alert-dashboard/prod merge-train-settings --json | jq -r '.revision')"
   cat > merge-train-rollback.json <<JSON
   {
     "deployment": "alert-dashboard/prod",
     "expectedRevision": ${rev},
     "flags": [
       { "key": "merge-train-enabled", "type": "boolean", "default": false },
       {
         "key": "merge-train-settings",
         "type": "variant",
         "value": "{\"coalesceWindowSeconds\":60,\"maxBatchSize\":6,\"maxPrsPerTrain\":15,\"speculativeOverlap\":true,\"trainFirst\":false}"
       }
     ]
   }
   JSON
   toolkit flags apply --file merge-train-rollback.json
   ```

3. Confirm live flag state and check for any queued batches needing action:

   ```bash
   toolkit flags list woodpecker/prod
   toolkit flags list alert-dashboard/prod
   toolkit merge trains --json
   toolkit merge list --needs-action --json
   ```

:::note
No OpenTofu apply is required for an incident rollback. Because `merge-writer`
still restricts `main` updates exclusively to `shepherdjerred-merge[bot]`, and
Hub enforces `ci/woodpecker/pr/ci-complete` again as soon as `trainFirst` is
`false`, unverified pull requests stay blocked. Re-adding
`ci/woodpecker/pr/ci-complete` to `monorepo_main` in
[`github.ts`](packages/homelab-cdktn/src/stacks/github.ts) is needed only when
permanently retiring Merge-Train-First.
:::

:::caution
Changing live flags without matching
[`managed-flag-inventory.json`](packages/feature-flags/src/managed-flag-inventory.json)
raises a `FlagsManagedFlagDrift` warning on the next two-minute sync. Leave the
drift alert open during a temporary rollback, or update the inventory if the
change is permanent.
:::

## Related

- [How CI selects work](/explanation/ci-pipeline-shape/#why-verification-runs-on-the-merge-train)
- [Operate feature flags and check the inventory](/how-to/check-flag-inventory/)
- [Change an OpenTofu stack](/how-to/change-an-opentofu-stack/)
- [Merge package README](packages/merge/README.md)
