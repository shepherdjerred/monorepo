---
title: Apply the apple and apple-portal stacks
description: Plan and apply the unattended App Store Connect (.p8) stack and the interactive 2FA Developer Portal, CloudKit, and Xcode Cloud stack from an operator workstation.
sidebar:
  order: 10
---

Two operator-run OpenTofu stacks manage Apple Developer Team `63ZAG7X889` from
[`packages/homelab/src/apple-apps.json`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/apple-apps.json).
`apple` uses an unattended `.p8` API key, while `apple-portal` requires an
interactive 2FA Apple Account web session.

Run every command from the repository root with the `mise`-pinned toolchain
(`go`, `opentofu`, and `asc`).

## 1. Edit desired state and synthesize

Declare Bundle IDs, capabilities, App Groups, iCloud containers, CloudKit
schemas, TestFlight groups, and Xcode Cloud webhooks in
[`packages/homelab/src/apple-apps.json`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/apple-apps.json).
Keep every target identifier and entitlement in sync with the package's
`project.yml`, `Info.plist`, and `*.entitlements` files.

Regenerate the committed OpenTofu JSON and verify the cross-repo manifest sync
test:

```bash
bun run --cwd packages/homelab-cdktn synth
bunx turbo run build typecheck test lint --filter=@homelab/cdktn
bun packages/homelab/scripts/tofu/tofu-stack.ts apple validate
bun packages/homelab/scripts/tofu/tofu-stack.ts apple-portal validate
```

## 2. Plan and apply `apple` (unattended `.p8`, zero 2FA)

`tofu-stack.ts` builds
[`packages/terraform-provider-apple`](https://github.com/shepherdjerred/monorepo/tree/main/packages/terraform-provider-apple)
into a throwaway filesystem mirror automatically. Confirm the homelab vault
holds `apple-tofu-state-passphrase` alongside the existing App Store Connect API
key item before the first run.

```bash
scripts/onepassword/with-service-account.sh \
  op run --env-file packages/homelab/src/tofu/service-account.env \
  --env-file packages/homelab/src/tofu/apple.env -- \
  bun packages/homelab/scripts/tofu/tofu-stack.ts apple plan
```

Inspect the plan and any `check` warnings (certificates expiring under 30 days
or `INVALID` provisioning profiles), then apply and confirm a clean follow-up
plan:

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

When deploying a CloudKit `.ckdb` schema to production, also authenticate
CloudKit Console and export `TF_VAR_cloudkit_management_token`:

```bash
mise exec -- asc cloudkit console login --apple-id "$ASC_WEB_APPLE_ID"
```

Plan and apply `apple-portal`:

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

## Stack split

| Stack          | Provider `auth_mode` | Credentials                                                       | Managed resources                                                        |
| -------------- | -------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `apple`        | `api_key`            | `.p8` key (`apple.env`), AES-GCM state passphrase                 | Bundle IDs, official capabilities, TestFlight, App metadata, cert checks |
| `apple-portal` | `web_session`        | Cached `asc` 2FA session, webhook token, AES-GCM state passphrase | App Groups, iCloud containers, CloudKit schemas, Xcode Cloud webhooks    |

## Related

- [Change an OpenTofu stack](/how-to/change-an-opentofu-stack/)
- [Apply the asuswrt stack](/how-to/apply-the-asuswrt-stack/)
