# terraform-provider-apple

Repository-owned OpenTofu provider (`registry.opentofu.org/shepherdjerred/apple`)
for managing Apple Developer Portal, App Store Connect, CloudKit, TestFlight,
and Xcode Cloud resources as code through `packages/homelab-cdktn`.

## Architecture

The provider delegates Apple authentication and API transport to the
`.mise.toml`-pinned `asc` CLI (`rorkai/App-Store-Connect-CLI`) and separates
unattended `.p8` API-key resources from interactive 2FA web-session resources:

- **`auth_mode = "api_key"`** (`apple` stack): Official App Store Connect REST
  API v1 via `.p8` key (`ASC_ISSUER_ID`, `ASC_KEY_ID`, `ASC_PRIVATE_KEY`).
  Zero 2FA; safe for unattended `plan` checks.
  - Resources: `apple_bundle_id`, `apple_bundle_id_capability`,
    `apple_xcode_cloud_workflow`, `apple_beta_group`,
    `apple_beta_app_localization`, `apple_app_metadata`, `apple_webhook`.
  - Data sources: `apple_app`, `apple_ci_product`, `apple_certificates`,
    `apple_profiles`, `apple_devices`.
- **`auth_mode = "web_session"`** (`apple-portal` stack): Interactive 2FA
  Developer Portal, CloudKit Console, and private Xcode Cloud `/ci/api`.
  Requires a cached session from `asc web auth login` (and `asc cloudkit console
  login` for production CloudKit schema deploys).

## Development

```bash
go test ./...
go vet ./...
golangci-lint run ./...
```
