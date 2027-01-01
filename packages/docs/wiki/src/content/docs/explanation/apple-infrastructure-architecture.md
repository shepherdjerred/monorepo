---
title: About the Apple infrastructure architecture
description: Why Apple Developer Team 63ZAG7X889 is split across two OpenTofu stacks sharing one in-repo provider, enforced by a single manifest registry, vaulted to 1Password, and monitored daily by Temporal.
sidebar:
  order: 14
---

Apple Developer Team `63ZAG7X889` is governed as code through one declarative
registry, two OpenTofu stacks backed by a single repository-owned Go provider,
and a daily Temporal audit. Imperative signing, notarization, and uploads stay
outside OpenTofu in release tooling.

```mermaid
flowchart LR
  accTitle: Apple infrastructure declarative, monitoring, and release boundaries
  accDescr: apple-apps.json is the single registry validated against six Apple package manifests in CI, synthesized into two encrypted OpenTofu stacks sharing terraform-provider-apple over the pinned asc CLI, and audited daily by a Temporal schedule into Prometheus and Alertmanager. Release builds run separately through native-release directly against Apple notary and App Store Connect services.

  Registry["apple-apps.json<br/>single source of truth"]
  Manifests["6 Apple packages<br/>project.yml / Info.plist / entitlements"]
  Sync["CI manifest sync<br/>apple-manifest-sync.test.ts"]

  AppleStack["apple stack<br/>api_key (.p8, zero 2FA)"]
  PortalStack["apple-portal stack<br/>web_session (2FA)"]
  Provider["terraform-provider-apple<br/>via mise-pinned asc"]
  Apple["Apple APIs & Portal"]
  State[("SeaweedFS state<br/>client-side AES-GCM")]
  Vault["1Password Homelab vault<br/>ScopedCredential gated"]

  Audit["Temporal schedule<br/>apple-asc-audit-daily"]
  Alerts["Prometheus + Alertmanager<br/>expiry, G1, profiles, drift"]
  Release["Imperative releases<br/>@shepherdjerred/native-release/asc"]

  Registry --> Sync
  Manifests --> Sync
  Registry --> AppleStack
  Registry --> PortalStack
  AppleStack --> Provider
  PortalStack --> Provider
  Provider --> Apple
  AppleStack --> State
  PortalStack --> State
  AppleStack -->|opted-in certs| Vault
  PortalStack -->|APNs / SIWA / CloudKit / API keys| Vault
  Registry --> Audit
  Apple -->|read-only .p8 audit| Audit
  Audit --> Alerts
  Release -.->|signs, notarizes, uploads| Apple
```

## Two OpenTofu stacks, one in-repo provider

Apple exposes team configuration across two incompatible authentication
boundaries. Official App Store Connect REST API v1 accepts unattended `.p8`
keys, whereas Apple Developer Portal, CloudKit Console, and private Xcode Cloud
`/ci/api` endpoints require an interactive 2FA Apple Account web session.

Combining both surfaces into one OpenTofu stack would break unattended
operations. Any expired 2FA session would block routine `plan` runs,
certificate expiry checks, and official API updates. Splitting the state into
[`apple`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab-cdktn/src/stacks/apple.ts)
(`auth_mode = "api_key"`) and
[`apple-portal`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab-cdktn/src/stacks/apple-portal.ts)
(`auth_mode = "web_session"`) isolates interactive 2FA to the resources Apple
refuses to expose over `.p8`.

Both stacks share one repository-owned Go provider,
[`packages/terraform-provider-apple`](https://github.com/shepherdjerred/monorepo/tree/main/packages/terraform-provider-apple).
Rather than reimplementing Apple's authentication protocols, SRP/2FA session
cookies, and private portal payloads in Go, the provider delegates API transport
to the `.mise.toml`-pinned `asc` CLI (`rorkai/App-Store-Connect-CLI`). Pinning
one CLI version keeps provider behaviour deterministic and gives operators the
exact same binary for ad-hoc inspection and release readiness checks.

`tofu-stack.ts` compiles the Go provider into a throwaway local filesystem
mirror on every `validate`, `plan`, and `apply`, following the same local
provider mechanism used by the `asuswrt` stack. In `web_session` mode, the
provider verifies the cached session up front and fails fast when it is missing
or expired. OpenTofu never blocks waiting for a 2FA prompt on a TTY.

## One registry and a both-sides CI gate

Every declarative Apple resource across the monorepo is defined in
[`packages/homelab/src/apple-apps.json`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/apple-apps.json)
and validated at load time by Zod schemas in
[`apple-apps-schemas.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/apple-apps-schemas.ts).
The registry separates app identities from team identities. Iris and Facet
share one TestFlight tester, but each app controls its own group memberships.
Apple lists a tester's memberships across the team. The provider filters those
memberships by app so a change to Iris preserves access to Facet.

Apple assigns the app ID during registration. Xcode assigns the product and
workflow IDs when the repository connects. The registry can describe the
workflow before that connection exists. Each stack generates resources only
when their required IDs are available.

A central registry only stays trustworthy if application source cannot drift
away from it.
[`apple-manifest-sync.test.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab-cdktn/src/apple-manifest-sync.test.ts)
enforces consistency from both sides in CI:

- **App manifests to registry:** parses every package's XcodeGen `project.yml`,
  `Info.plist`, `*.entitlements`, and Scout Desktop `packaging/*.json` files,
  failing if any shipped target, Team ID, Bundle ID, App Group, iCloud
  container, or capability disagrees with `apple-apps.json`.
- **Registry to repository and platform model:** verifies every Xcode Cloud
  workflow's `containerFilePath` and scheme exist in the repository, and
  requires every Xcode Cloud webhook hostname to be declared in
  [`packages/homelab/src/platform-model.json`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/platform-model.json).

Adding a new target or entitlement in an app without updating `apple-apps.json`
fails CI before merge, rather than failing later during a signing or TestFlight
upload.

## Secret lifecycle, 1Password vaulting, and encrypted state

Apple treats newly minted signing certificates, APNs push keys, Sign in with
Apple keys, App Store Connect API keys, and CloudKit server-to-server keys and
tokens as one-shot secrets. Apple returns the private key material once at
creation time and never lets you download it again.

Leaving minted keys only inside OpenTofu state makes them awkward to consume,
while copying them by hand invites drift and accidental leaks. Instead, when an
entry in `apple-apps.json` opts into `onepasswordItemTitle`, the CDKTN helpers
([`apple-official-helpers.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab-cdktn/src/stacks/apple-official-helpers.ts)
and
[`apple-portal-helpers.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab-cdktn/src/stacks/apple-portal-helpers.ts))
call
[`onePasswordWrite`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab-cdktn/src/onepassword.ts).
That emits a `onepassword_item` resource writing `CONCEALED` fields into
`HOMELAB_VAULT_ID` via `OP_SERVICE_ACCOUNT_TOKEN`.

Vault writes are gated by the homelab platform model. Every `onepassword_item`
synthesized by a stack must match a declared `ScopedCredential` in
[`packages/homelab/src/platform-model.json`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/platform-model.json).
The platform rules in
[`rules.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/platform-model/rules.ts)
reject both undeclared writers (`onePasswordWritersWithoutDefinition`) and
declared credentials without a matching stack writer
(`scopedCredentialsWithoutWriter`), so credentials never enter the vault
untracked.

Because OpenTofu state and saved plans still contain sensitive resource
attributes, both `apple` and `apple-portal` enforce client-side PBKDF2 +
AES-GCM encryption through
[`encryptStateAndPlans`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab-cdktn/src/encryption.ts)
before state is written to SeaweedFS. Separate passphrases
(`apple-tofu-state-passphrase` and `apple-portal-tofu-state-passphrase`) isolate
the two encrypted state files.

## Continuous unattended monitoring via Temporal

OpenTofu `check` blocks in the `apple` stack catch certificates expiring under
30 days, legacy G1 Developer ID certificates, and `INVALID` provisioning
profiles, but they only evaluate when an operator runs `plan`. Waiting for a
human `plan` turns silent certificate expiry or out-of-band portal edits into a
release-day surprise.

Continuous detection therefore runs in Temporal through the
[`apple-asc-audit-daily`](https://github.com/shepherdjerred/monorepo/blob/main/packages/temporal/src/schedules/apple/apple-asc-audit-schedule.ts)
schedule (daily at 14:00 UTC on `temporal-infra-worker`). The
[`auditAppleAsc`](https://github.com/shepherdjerred/monorepo/blob/main/packages/temporal/src/activities/apple-asc-audit.ts)
activity compares live App Store Connect certificates, provisioning profiles,
and Bundle ID capabilities against the bundled copy of `apple-apps.json`.

The worker intentionally avoids shelling out to `asc`. Instead,
[`apple-asc-client.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/temporal/src/lib/apple-asc-client.ts)
implements a small, pure TypeScript App Store Connect REST API v1 client using
`node:crypto` ES256 JWT signing and origin-pinned pagination over the read-only
`.p8` key mounted from 1Password. That keeps the Temporal worker container free
of extra third-party binaries and gives Temporal deterministic retries.

Each completed run updates six Prometheus gauges in
[`metrics-apple-asc.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/temporal/src/observability/apple/metrics-apple-asc.ts)
atomically, so a partial API failure never publishes half-updated metrics or
advances the freshness timestamp. Five `PrometheusRule` alerts in
[`apple-asc.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/monitoring/monitoring/rules/platform/apple-asc.ts)
evaluate those gauges:

- `AppleCertificateExpiringSoon` when any active certificate has under 30 days
  remaining.
- `AppleDeveloperIdG1CertPresent` when any active legacy G1
  `DEVELOPER_ID_APPLICATION` certificate (Sub-CA expiring February 1, 2027) is
  still present.
- `AppleProvisioningProfileInvalid` when any provisioning profile enters the
  `INVALID` state.
- `AppleAscBundleIdDrift` when live Bundle IDs or capabilities diverge from
  `apple-apps.json`.
- `AppleAscAuditStale` when no audit run reports within 36 hours (held for 25
  hours to absorb worker restarts).

For Bundle ID and capability drift,
[`apple-asc-drift-alert.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/temporal/src/shared/alerts/apple-asc-drift-alert.ts)
also pushes or resolves an Alertmanager notification containing the exact
missing Bundle IDs and capability mismatches.

## Declarative state versus imperative release pipelines

OpenTofu owns durable control-plane configuration: identifiers, capabilities,
registered devices, beta groups, age ratings, workflows, and webhooks. It does
not own per-commit release artifacts.

Signing `.app` bundles and disk images, submitting notarization archives,
stapling tickets, running Gatekeeper assessments, checking Developer ID G1
compliance, and validating or uploading release builds are imperative actions
bound to a specific build artifact. Those workflows live in
`@shepherdjerred/native-release`
([`@shepherdjerred/native-release/apple`](https://github.com/shepherdjerred/monorepo/blob/main/packages/native-release/src/apple.ts)
and `@shepherdjerred/native-release/asc`), keeping release scripts composable
without churning OpenTofu state on every build.

## The remaining Apple website-only boundary

A narrow set of operations stays outside automation by design, because Apple
restricts them to web flows or human legal authority:

- **Initial Xcode Cloud ↔ GitHub OAuth onboarding:** linking a GitHub
  repository to an Xcode Cloud product requires an interactive browser OAuth
  consent flow once per product. After onboarding, workflows, environment
  variables, settings, and webhooks are managed declaratively.
- **Developer Program membership and legal agreements:** annual membership
  renewals, Paid Applications schedules, and tax or banking updates require
  Account Holder sign-off in App Store Connect.
- **Permanent iCloud container deletion:** Apple forbids deleting an iCloud
  container once created. The `apple-portal` stack mirrors that constraint with
  `prevent_destroy = true` on every `apple_icloud_container` resource so
  OpenTofu never attempts an impossible destroy.

## Related

- [Apply the apple and apple-portal stacks](/how-to/apply-the-apple-stacks/)
- [About the hand-applied asuswrt stack](/explanation/homelab/asuswrt-local-apply/)
- [One platform model, two synthesizers](/explanation/homelab/one-platform-model-two-synthesizers/)
- [Why macos-cross-compiler builds like Xcode](/explanation/macos-cross-compiler/)
- [Temporal schedules](/reference/temporal-schedules/)
