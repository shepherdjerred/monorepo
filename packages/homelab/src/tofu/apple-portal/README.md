# apple-portal — Interactive 2FA Developer Portal, CloudKit & Xcode Cloud

Manages Apple Developer Team `63ZAG7X889` resources that Apple restricts to
interactive web sessions (Apple Developer Portal, CloudKit Console, and private
Xcode Cloud `/ci/api`) through the in-repo
[`terraform-provider-apple`](../../../terraform-provider-apple/) (`auth_mode =
"web_session"`):

- App Groups and authoritative Bundle ID ↔ App Group bindings
- Permanent iCloud containers (`prevent_destroy = true`; Apple forbids deletion)
  and Bundle ID ↔ iCloud container bindings
- Developer Portal-only Bundle ID capabilities
- CloudKit `.ckdb` schemas (dev import via `CLOUDKIT_MANAGEMENT_TOKEN` +
  guarded production promotion via `asc cloudkit schema deploy --fail-on-breaking`)
- Private Xcode Cloud shared env vars/secrets, workflow patches, settings, and
  build webhooks (`https://xcode-cloud-webhook.sjer.red/hook/<token>`)

## Source of truth

Edit `packages/homelab/src/apple-apps.json` (and
`packages/homelab-cdktn/src/stacks/apple-portal.ts` for structural changes),
then run `bun run --cwd packages/homelab-cdktn synth` and commit `main.tf.json`.

## Usage (interactive 2FA, operator-only)

Authenticate once on your workstation before planning or applying:

```bash
export ASC_WEB_APPLE_ID="your-apple-id@example.com"
mise exec -- asc web auth login --apple-id "$ASC_WEB_APPLE_ID"
# Required only when deploying CloudKit schemas to production:
mise exec -- asc cloudkit console login --apple-id "$ASC_WEB_APPLE_ID"

# Offline validation (no 2FA session needed)
bun packages/homelab/scripts/tofu/tofu-stack.ts apple-portal validate

# Plan & apply (requires cached web session + 1Password items)
scripts/onepassword/with-service-account.sh \
  op run --env-file packages/homelab/src/tofu/service-account.env \
  --env-file packages/homelab/src/tofu/apple-portal.env -- \
  bun packages/homelab/scripts/tofu/tofu-stack.ts apple-portal plan

scripts/onepassword/with-service-account.sh \
  op run --env-file packages/homelab/src/tofu/service-account.env \
  --env-file packages/homelab/src/tofu/apple-portal.env -- \
  bun packages/homelab/scripts/tofu/tofu-stack.ts apple-portal apply
```

If the cached session has expired, `terraform-provider-apple` fails fast during
provider configuration instead of hanging on a TTY prompt.

State is stored in SeaweedFS (`apple-portal/terraform.tfstate`) with enforced
client-side AES-GCM encryption (`TOFU_STATE_ENCRYPTION_PASSPHRASE`).
