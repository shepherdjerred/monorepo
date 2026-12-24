# apple — Official App Store Connect API (.p8)

Manages Apple Developer Team `63ZAG7X889` resources exposed on the official App
Store Connect REST API v1 through the in-repo
[`terraform-provider-apple`](../../../terraform-provider-apple/) backed by the
`.mise.toml`-pinned `asc` CLI:

- Bundle IDs and official capabilities for all first-party monorepo Apple apps
  (`tasks-for-obsidian`, `tasknotes-macos`, `hkctl`, `macos-machine-vitals`,
  `scout-for-lol/packages/desktop`)
- App Store Connect app metadata (`apple_app_metadata`, update-only) and
  TestFlight beta groups / localizations
- Read-only signing certificate, provisioning profile, and device inventory
  with OpenTofu `check` blocks alerting on certificates expiring in under 30
  days or `INVALID` provisioning profiles

Interactive 2FA Developer Portal, iCloud/CloudKit, and private Xcode Cloud
`/ci/api` resources live in [`apple-portal`](../apple-portal/README.md).

## Source of truth

Edit `packages/homelab/src/apple-apps.json` (and
`packages/homelab-cdktn/src/stacks/apple.ts` for structural changes), then run
`bun run --cwd packages/homelab-cdktn synth` and commit the updated
`main.tf.json`. Never edit `main.tf.json` by hand.

## Usage (unattended `.p8` key, zero 2FA)

`tofu-stack.ts` builds `packages/terraform-provider-apple` into a throwaway
filesystem mirror automatically for `validate`, `plan`, and `apply`:

```bash
# Offline validation (no credentials)
bun packages/homelab/scripts/tofu/tofu-stack.ts apple validate

# Unattended read-only plan via 1Password service account
scripts/onepassword/with-service-account.sh \
  op run --env-file packages/homelab/src/tofu/service-account.env \
  --env-file packages/homelab/src/tofu/apple.env -- \
  bun packages/homelab/scripts/tofu/tofu-stack.ts apple plan

# Operator apply
scripts/onepassword/with-service-account.sh \
  op run --env-file packages/homelab/src/tofu/service-account.env \
  --env-file packages/homelab/src/tofu/apple.env -- \
  bun packages/homelab/scripts/tofu/tofu-stack.ts apple apply
```

State is stored in SeaweedFS (`apple/terraform.tfstate`) with enforced
client-side AES-GCM encryption (`TOFU_STATE_ENCRYPTION_PASSPHRASE`).
