---
title: Apply the apple and apple-portal stacks
description: Plan and apply the unattended App Store Connect (.p8) stack, authenticate the interactive 2FA portal stack, vault minted keys to 1Password, and run release-time readiness checks.
sidebar:
  order: 10
---

Two operator-run OpenTofu stacks manage Apple Developer Team `63ZAG7X889` from
[`packages/homelab/src/apple-apps.json`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/apple-apps.json).
`apple` uses an unattended `.p8` API key, while `apple-portal` requires an
interactive 2FA Apple Account web session.

Run every command from the repository root with the `mise`-pinned toolchain
(`go`, `opentofu`, and `asc`). See
[About the Apple infrastructure architecture](/explanation/apple-infrastructure-architecture/)
for the design rationale and boundaries.

## Managed packages

All six Apple-shipping monorepo packages are declared in
[`packages/homelab/src/apple-apps.json`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/apple-apps.json)
and enforced in CI by
[`apple-manifest-sync.test.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab-cdktn/src/apple-manifest-sync.test.ts):

| Package                                   | Targets                                                                                     | Source manifests checked             |
| ----------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------ |
| `packages/tasks-for-obsidian`             | `TasksForObsidian`, `TasksWidget`, `FacetShareExtension`, `FacetWatch`, `FacetWatchWidgets` | `ios/project.yml`, `*.entitlements`  |
| `packages/tasknotes-macos`                | `TaskNotes`                                                                                 | `project.yml`, `*.entitlements`      |
| `packages/macos-ai-subscription-tracker`  | `QuotaBar`                                                                                  | `project.yml`, `*.entitlements`      |
| `packages/hkctl`                          | `hkctl`                                                                                     | `project.yml`                        |
| `packages/macos-machine-vitals`           | `MachineVitals`                                                                             | `Resources/Info.plist`               |
| `packages/scout-for-lol/packages/desktop` | `ScoutDesktopStable`, `ScoutDesktopBeta`                                                    | `packaging/stable.json`, `beta.json` |

## 1. Edit desired state and synthesize

Declare Bundle IDs, capabilities, registered devices, opted-in signing
certificates, App Groups, iCloud containers, CloudKit schemas and keys, APNs
push keys, Sign in with Apple keys, TestFlight groups and testers, age ratings,
and Xcode Cloud workflows and webhooks in
[`packages/homelab/src/apple-apps.json`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/apple-apps.json).

Keep every target identifier and entitlement in sync with the package's
`project.yml`, `Info.plist`, `*.entitlements`, or `packaging/*.json` files.

If you set `onepasswordItemTitle` on a certificate, APNs push key, Sign in with
Apple key, App Store Connect API key, or CloudKit key/token, also register that
item title under `scopedCredentials` in
[`packages/homelab/src/platform-model.json`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/platform-model.json).
Minted secrets are written to `HOMELAB_VAULT_ID` (`v64ocnykdqju4ui6j6pua56xw4`)
via `OP_SERVICE_ACCOUNT_TOKEN`.

Regenerate the committed OpenTofu JSON, run the cross-repo manifest sync gate,
and validate both stacks offline:

```bash
bun run --cwd packages/homelab-cdktn synth
bunx turbo run build typecheck test lint --filter=@homelab/cdktn
bun packages/homelab/scripts/tofu/tofu-stack.ts apple validate
bun packages/homelab/scripts/tofu/tofu-stack.ts apple-portal validate
```

## 2. Plan and apply `apple` (unattended `.p8`, zero 2FA)

`tofu-stack.ts` compiles
[`packages/terraform-provider-apple`](https://github.com/shepherdjerred/monorepo/tree/main/packages/terraform-provider-apple)
into a throwaway filesystem mirror automatically. Confirm the homelab vault
holds `apple-tofu-state-passphrase` alongside the App Store Connect `.p8` API
key item before the first run; `scripts/onepassword/with-service-account.sh`
also injects `OP_SERVICE_ACCOUNT_TOKEN` for any opted-in certificate vaulted to
1Password.

```bash
scripts/onepassword/with-service-account.sh \
  op run --env-file packages/homelab/src/tofu/service-account.env \
  --env-file packages/homelab/src/tofu/apple.env -- \
  bun packages/homelab/scripts/tofu/tofu-stack.ts apple plan
```

Inspect the plan and any `check` warnings (certificates expiring under 30 days,
legacy G1 Developer ID certificates, or `INVALID` provisioning profiles), then
apply and confirm a clean follow-up plan:

```bash
scripts/onepassword/with-service-account.sh \
  op run --env-file packages/homelab/src/tofu/service-account.env \
  --env-file packages/homelab/src/tofu/apple.env -- \
  bun packages/homelab/scripts/tofu/tofu-stack.ts apple apply

scripts/onepassword/with-service-account.sh \
  op run --env-file packages/homelab/src/tofu/service-account.env \
  --env-file packages/homelab/src/tofu/apple.env -- \
  bun packages/homelab/scripts/tofu/tofu-stack.ts apple plan --expect-no-changes
```

## 3. Authenticate and apply `apple-portal` (interactive 2FA)

Create a cached Apple Account web session on the workstation first. The provider
never prompts for 2FA inside OpenTofu and fails fast if the session is missing
or expired.

```bash
export ASC_WEB_APPLE_ID="your-apple-id@example.com"
mise exec -- asc web auth login --apple-id "$ASC_WEB_APPLE_ID"
```

When deploying a CloudKit `.ckdb` schema to production or managing CloudKit
keys, also authenticate CloudKit Console and export
`TF_VAR_cloudkit_management_token` when required:

```bash
mise exec -- asc cloudkit console login --apple-id "$ASC_WEB_APPLE_ID"
```

Confirm the homelab vault holds `apple-portal-tofu-state-passphrase` and the
Xcode Cloud webhook token item, then plan and apply `apple-portal`:

```bash
scripts/onepassword/with-service-account.sh \
  op run --env-file packages/homelab/src/tofu/service-account.env \
  --env-file packages/homelab/src/tofu/apple-portal.env -- \
  bun packages/homelab/scripts/tofu/tofu-stack.ts apple-portal plan

scripts/onepassword/with-service-account.sh \
  op run --env-file packages/homelab/src/tofu/service-account.env \
  --env-file packages/homelab/src/tofu/apple-portal.env -- \
  bun packages/homelab/scripts/tofu/tofu-stack.ts apple-portal apply
```

:::caution
Apple permanently forbids deleting iCloud containers once registered, and
changing App Group or iCloud container bindings invalidates existing
provisioning profiles for that Bundle ID. Verify the exact identifier and plan
diff before applying `apple-portal`.
:::

## 4. Run release-time notarization and readiness checks

Declarative stacks do not build, sign, notarize, or upload binaries. For macOS
and App Store releases, use `@shepherdjerred/native-release/asc` (alongside
[`@shepherdjerred/native-release/apple`](https://github.com/shepherdjerred/monorepo/blob/main/packages/native-release/src/apple.ts))
for signing, notarization, and build uploads, and run the strict `asc`
pre-submission checks before shipping:

```bash
# Block releases if any active Developer ID certificate still uses the legacy G1 Sub-CA
scripts/onepassword/with-service-account.sh \
  op run --env-file packages/homelab/src/tofu/apple.env -- \
  mise exec -- asc certificates developer-id-check --strict

# Validate App Store metadata, build readiness, and age/pricing declarations
scripts/onepassword/with-service-account.sh \
  op run --env-file packages/homelab/src/tofu/apple.env -- \
  mise exec -- asc validate --app 6761585663 --strict
```

Pass `--deep --apple-id "$ASC_WEB_APPLE_ID"` to `asc validate` when a cached web
session is active to also verify App Privacy publication and legal agreements.

## Stack split

| Stack          | Provider `auth_mode` | Credentials                                                                                                  | Managed resources                                                                                                                             |
| -------------- | -------------------- | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `apple`        | `api_key`            | `.p8` key (`apple.env`), `OP_SERVICE_ACCOUNT_TOKEN`, AES-GCM state passphrase                                | Bundle IDs, official capabilities, devices, opted-in certs (vaulted), profiles, TestFlight groups/testers, age ratings, Xcode Cloud workflows |
| `apple-portal` | `web_session`        | Cached `asc` 2FA session, webhook token (`apple-portal.env`), `OP_SERVICE_ACCOUNT_TOKEN`, AES-GCM passphrase | App Groups, iCloud containers, CloudKit schemas/keys/tokens (vaulted), APNs & SIWA keys (vaulted), Xcode Cloud env vars/settings/webhooks     |

## Related

- [About the Apple infrastructure architecture](/explanation/apple-infrastructure-architecture/)
- [Change an OpenTofu stack](/how-to/change-an-opentofu-stack/)
- [Apply the asuswrt stack](/how-to/apply-the-asuswrt-stack/)
