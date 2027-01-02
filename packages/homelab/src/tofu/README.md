# OpenTofu Infrastructure

Manages external resources with [OpenTofu](https://opentofu.org/), including infrastructure, platform organization settings, and replaceable application credentials for services such as Discord, OpenAI, Anthropic, and Google.

Local application credential adoption is available in
[`application-secrets`](application-secrets/README.md). Its wrapper permits
validation and operator-only, preserve-value adoption at an exact source
revision. General apply and rotation remain disabled. The read-only vault audit
and handoff previews support review without CI vault-write access.

## Structure

```text
tofu/
├── apple/               # Official App Store Connect API (.p8, local-run only)
├── apple-portal/        # Interactive 2FA Apple Developer Portal, CloudKit & Xcode Cloud (local-run only)
├── application-secrets/ # Application credential adoption (validate-only)
├── argocd/              # Scoped ArgoCD account tokens, stored in 1Password
├── arr/                 # Radarr/Sonarr/Prowlarr config, imported from the live instances
├── asuswrt/             # Asus routers & APs (custom provider, local-run only)
├── backblaze/           # Backup buckets and scoped keys; Velero writes to sjerred-velero (operator-applied)
├── cloudflare/          # DNS zones, records, redirects, R2 buckets and the mail/TLS baseline
├── cloudflare-tokens/   # Scoped API tokens, isolated from the DNS stack
├── discord/             # Imported Discord bot application settings
├── dockerhub/           # Docker Hub repositories
├── dockerhub-tokens/    # Docker Hub access tokens (operator-applied)
├── github/              # Repository settings and branch rulesets
├── openai/              # OpenAI projects, users, roles, alerts, and service accounts
├── anthropic/           # Anthropic workspaces, members, and imported API-key metadata
├── anthropic-federation/ # Anthropic workload identity federation (staged for Delivery reviewed-plan)
├── google/              # Per-workload Gemini API projects and budgets (operator-applied)
├── seaweedfs/           # SeaweedFS S3 bucket management (AWS provider, custom endpoint)
└── tailscale/           # Tailnet ACL policy (deny-by-default access control) and the tag on Iris's Mac
```

Each subdirectory is an independent root module with its own S3 state on
SeaweedFS, provider configuration and variables. Every stack declares all three
in its TypeScript source and holds them in `main.tf.json`.

### Stacks synthesized from TypeScript

`anthropic`, `anthropic-federation`, `apple`, `apple-portal`, `application-secrets`, `argocd`, `asuswrt`, `arr`, `backblaze`, `cloudflare`, `cloudflare-tokens`, `discord`, `dockerhub`, `dockerhub-tokens`, `github`, `google`, `openai`, `seaweedfs` and `tailscale` have no root `.tf` files.
Their configuration is
`main.tf.json`, synthesized by the [CDK Terrain](https://cdktn.io/docs) app in
[`packages/homelab-cdktn`](../../../homelab-cdktn) and committed next to the stack's `.terraform.lock.hcl`.
OpenTofu, `tofu-stack.ts`, the stack archive and Delivery read that file like
any other configuration; nothing synthesizes at plan or apply time. Never edit
`main.tf.json` by hand:

```bash
bunx turbo run generate --filter=@homelab/cdktn   # provider bindings (cdktn get, needs tofu, Node and Go)
bun run --cwd packages/homelab-cdktn synth    # rewrite src/tofu/<stack>/main.tf.json
bunx turbo run build test --filter=@homelab/cdktn # fails when a committed file is stale
```

A stack is its synthesized `main.tf.json` and holds no HCL: `tofu-stack.ts`,
the archive producer and the homelab tests refuse a directory without that
file, or with a `.tf` file at its root or in a local module. Resource addresses
are the construct ids in `packages/homelab-cdktn/src/stacks/<stack>.ts`, so renaming one is a
state change. A synthesized stack is accepted only on a plan against live state
that reports no changes. `tofu validate -backend=false` does not evaluate the
`encryption` block, so validation alone does not prove an encrypted stack.

The two local modules the
`cloudflare` root used to call are TypeScript constructs; each of their
resources is a root resource with a `moved` block from its old
`module.<name>…` address, kept until state no longer holds it.

### Provider versions

`provider-versions.json` in this directory is the one place a provider version
is pinned. Bindings are generated for the entries marked `"bindings": true`, at
exactly the pinned version, and a synthesized stack's lock file must select
that same version; the `@homelab/cdktn` tests fail otherwise. The stack runner
also builds the repository-owned AsusWRT provider at the version pinned there.

Renovate bumps a pin through a regex manager. Renovate here is Mend-hosted and
cannot run commands after an upgrade, so a pin bump is finished by hand on its
branch:

```bash
bun run --cwd packages/homelab-cdktn providers:refresh            # every stack
bun run --cwd packages/homelab-cdktn providers:refresh -- argocd  # named stacks only
bun run --cwd packages/homelab-cdktn providers:refresh -- --check # report only
```

It moves each stack's `.terraform.lock.hcl` to the pins, regenerates the
bindings and re-synthesizes. It reads provider registries and never
initializes a backend. A lock moved to a new version is a provider upgrade:
accept it on a plan against live state like any other stack change. Nothing
else maintains a lock file.

To add a stack, follow `packages/homelab-cdktn/README.md`.

## Prerequisites

- OpenTofu (`mise` manages the version)
- `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` — SeaweedFS credentials for the state backend (needed by every stack's `init`)
- Per-stack credentials:
  - `cloudflare` — `CLOUDFLARE_API_TOKEN`, `TF_VAR_cloudflare_account_id`
  - `github` — `TF_VAR_github_token` (fine-grained PAT, classic PAT, or GitHub App token)
  - `tailscale` — `TAILSCALE_OAUTH_CLIENT_ID` / `TAILSCALE_OAUTH_CLIENT_SECRET` (scopes `policy_file` and `devices:core`, with `tag:assistant`)
  - `apple` — `ASC_ISSUER_ID`, `ASC_KEY_ID`, `ASC_PRIVATE_KEY`, and `TOFU_STATE_ENCRYPTION_PASSPHRASE` (`apple.env`; unattended `.p8` key, zero 2FA)
  - `apple-portal` — `ASC_WEB_APPLE_ID` (cached `asc web auth login` 2FA session), `XCODE_CLOUD_WEBHOOK_TOKEN`, optional `TF_VAR_cloudkit_management_token`, and `TOFU_STATE_ENCRYPTION_PASSPHRASE` (`apple-portal.env`)
  - `argocd` — the `tofu-argocd` account's token as `TOFU_ARGOCD_AUTH_TOKEN` (`argocd.env`) plus `OP_SERVICE_ACCOUNT_TOKEN` for 1Password item writes
  - `dockerhub` — `DOCKERHUB_USERNAME`, the repository-management PAT `DOCKERHUB_MANAGEMENT_TOKEN`, and `TOFU_STATE_ENCRYPTION_PASSPHRASE`
  - `arr` — Radarr/Sonarr/Prowlarr API credentials (see `packages/homelab-cdktn/src/stacks/arr.ts`)
  - `asuswrt` — `TF_VAR_asuswrt_username` / `TF_VAR_asuswrt_password`, the shared router/AP admin login
  - `backblaze` — master `B2_APPLICATION_KEY_ID` / `B2_APPLICATION_KEY` for an account in `us-west-004`, `OP_ACCOUNT` for the 1Password provider's desktop-app auth, and `TOFU_STATE_ENCRYPTION_PASSPHRASE`. A plan alone can instead use `backblaze-plan.env`: a restricted list/read B2 key and the read-only `tofu-reader` service account token (see [Read-only plans of operator-only stacks](#read-only-plans-of-operator-only-stacks))
  - `discord` — one bot token per imported application plus `TOFU_STATE_ENCRYPTION_PASSPHRASE`
  - `openai` — `OPENAI_ADMIN_KEY`, `OPENAI_CERTIFICATE_VALUES_JSON`, and `TOFU_STATE_ENCRYPTION_PASSPHRASE`
  - `anthropic` — `ANTHROPIC_ADMIN_API_KEY` and `TOFU_STATE_ENCRYPTION_PASSPHRASE`
  - `anthropic-federation` — `ANTHROPIC_ADMIN_API_KEY`, dedicated machine `OP_SERVICE_ACCOUNT_TOKEN`, `TOFU_STATE_ENCRYPTION_PASSPHRASE`, and admin federation identifiers (`ANTHROPIC_ADMIN_ORGANIZATION_ID`, `ANTHROPIC_ADMIN_FEDERATION_RULE_ID`, `ANTHROPIC_ADMIN_SERVICE_ACCOUNT_ID`) isolated in `anthropic-federation-tofu-credentials`. Delivery Jobs mount a projected JWT from `delivery-anthropic-federation-admin` at `/var/run/secrets/anthropic-federation-admin/token` (`audience: https://api.anthropic.com`, `expirationSeconds: 600`) and exchange it via RFC 7523 into an in-memory `org:admin` `ANTHROPIC_AUTH_TOKEN` passed only to the `tofu` child process. Local `tofu-stack.ts` runs accept either an explicit `ANTHROPIC_AUTH_TOKEN` (`ant auth login --scope org:admin`) or the projected token file when present.
  - `google` — the operator's Application Default Credentials, `OP_ACCOUNT` for the 1Password provider's desktop-app auth, and `TOFU_STATE_ENCRYPTION_PASSPHRASE`. A plan alone can instead use `google-plan.env`: the viewer-only `tofu-plan-reader` service account key as `GOOGLE_CREDENTIALS` and the read-only `tofu-reader` service account token
  - `cloudflare-tokens` — a bootstrap `CLOUDFLARE_API_TOKEN` and `TOFU_STATE_ENCRYPTION_PASSPHRASE`

Non-secret platform desired state is committed in each platform stack's
`desired-state.json` and checked against `platform-desired-state.schema.json`.
`packages/homelab/scripts/tofu/tofu-stack.ts` injects that state as typed variables
and builds every child environment from an allowlist. Vendor admin keys,
generated credentials, certificate material, bot tokens, and each
stack's unique state passphrase remain in 1Password.

To validate without state or platform access, run
`bun packages/homelab/scripts/tofu/tofu-stack.ts <stack> validate`.

### Unattended local 1Password access

The `argocd` stack updates an item in the homelab vault. The Connect token used
by the in-cluster operator can read this vault but cannot write it. Desktop app
authentication prompts for each provider or CLI invocation. Use a separate
1Password service account for operator-run work:

1. In 1Password.com, create a service account with **Read Items** and **Write
   Items** access only to the homelab vault (`v64ocnykdqju4ui6j6pua56xw4`).
   Leave vault creation and access to other vaults disabled. Save the token in
   your Personal vault, which service accounts cannot access.
2. On the operator's Mac, copy the newly issued token into the login Keychain
   once with the enrollment helper. It accepts the full token as hidden terminal
   input, validates it with service-account authentication, and updates the
   Keychain entry. The `security add-generic-password -w` password prompt can
   truncate long tokens, so do not use it here. Do not paste the token into a
   shell argument, environment file, terminal output, or repository file:

   ```bash
   swift scripts/onepassword/enroll-service-account.swift
   ```

3. Prefix commands that need this vault with the wrapper. It reads the token
   from Keychain into the child process environment without invoking desktop
   authentication. An already supplied `OP_SERVICE_ACCOUNT_TOKEN` also works
   on non-macOS hosts. The separate `service-account.env` contains only vault
   references the service account can read; the general `.env` also contains
   Personal vault references. The ArgoCD plan or apply adds `argocd.env`, the
   `tofu-argocd` account's token. Do not print the token:

   ```bash
   scripts/onepassword/with-service-account.sh op vault list
   scripts/onepassword/with-service-account.sh \
     op run --env-file packages/homelab/src/tofu/service-account.env \
     --env-file packages/homelab/src/tofu/argocd.env -- \
     bun packages/homelab/scripts/tofu/tofu-stack.ts argocd plan
   ```

The service account's vault access and permissions are fixed at creation. Revoke
and replace it if the token is exposed or the scope needs to change. The same
wrapper works for the vault snapshot command; it does not change Kubernetes
operator credentials or grant CI jobs write access.

#### Read-only plans of operator-only stacks

`backblaze` and `google` apply with credentials that can change their
platforms, so agents plan them through a second, read-only path instead:

- The `tofu-reader` 1Password service account has **Read Items** only on the
  homelab vault and the "Homelab (Tofu read-only)" vault
  (`5ednlgta4smvng3uxldo4liepu`). Its token lives in the login Keychain under
  `monorepo-homelab-tofu-reader-1password-service-account`.
- The read-only vault holds `backblaze-tofu-plan-reader`, a B2 key restricted
  to listing and reading keys and buckets, and `google-tofu-plan-reader`, a key
  for `tofu-plan-reader@sjerred-llm-admin.iam.gserviceaccount.com` with
  `roles/viewer`, `roles/serviceusage.apiKeysViewer`, and
  `roles/cloudquotas.viewer` on each workload project,
  `roles/serviceusage.serviceUsageConsumer` on the quota project, and
  `roles/billing.viewer` on the billing account.

These are bootstrap credentials minted by hand, like the stacks' own write
credentials; neither stack manages them. A new Google workload project needs the
three project roles granted to the reader before its next read-only plan (see
[Google](#google)).

`tofu-stack.ts` selects the read-only credentials for `plan` when
`OP_SERVICE_ACCOUNT_TOKEN` is set and `OP_ACCOUNT` is not. The 1Password
provider then authenticates with the service account token, and the Google
provider uses `GOOGLE_CREDENTIALS` in preference to any Application Default
Credentials. `apply` always requires the operator credentials above.

Enroll the token once, as for the homelab account, then plan:

```bash
ONEPASSWORD_SERVICE_ACCOUNT=tofu-reader swift scripts/onepassword/enroll-service-account.swift

ONEPASSWORD_SERVICE_ACCOUNT=tofu-reader scripts/onepassword/with-service-account.sh \
  op run --env-file packages/homelab/src/tofu/service-account.env \
  --env-file packages/homelab/src/tofu/backblaze-plan.env -- \
  bun packages/homelab/scripts/tofu/tofu-stack.ts backblaze plan

ONEPASSWORD_SERVICE_ACCOUNT=tofu-reader scripts/onepassword/with-service-account.sh \
  op run --env-file packages/homelab/src/tofu/service-account.env \
  --env-file packages/homelab/src/tofu/google-plan.env -- \
  bun packages/homelab/scripts/tofu/tofu-stack.ts google plan
```

The wrapper refuses an inherited `OP_SERVICE_ACCOUNT_TOKEN` when
`tofu-reader` is selected, so a homelab token never stands in for it. The state
passphrase still decrypts each stack's state, and a plan takes the state lock.

## Usage

The platform stacks must be run through the wrapper so their committed
desired-state registries and allowlisted credentials are injected:

```bash
bun packages/homelab/scripts/tofu/tofu-stack.ts openai plan
bun packages/homelab/scripts/tofu/tofu-stack.ts openai apply
```

For the established infrastructure stacks, direct OpenTofu commands remain
supported when their variables and backend credentials are supplied manually:

```bash
tofu -chdir=cloudflare init
tofu -chdir=cloudflare plan
tofu -chdir=cloudflare apply
```

## CI/CD

Woodpecker runs backend-disabled OpenTofu validation on PRs when infrastructure
inputs change, without provider or remote-state credentials. CI does not plan
or apply infrastructure.

Every default-branch build also freezes each stack as an immutable,
content-addressed archive (`s3://delivery-artifacts/tofu/<stack>/<digest>.tar`)
and registers it with Delivery under the `tofu-<stack>` service. An archive
holds the stack directory under its repository path, including
`.terraform.lock.hcl`, plus the repository files the
stack's `externalFiles` entry in `scripts/tofu/tofu-stack-manifest.ts`
declares; `.terraform/`, state, saved plans, `tests/` and `desired-state.json`
are left out. A configuration that reads a file outside its directory must
declare it there: the homelab test suite and the archive producer fail on an
undeclared read, an unread declaration, or a declared file that does not
exist. Every stack's S3 backend sets `use_lockfile = true`, so concurrent runs
serialize on the state bucket's lock object rather than on a shared checkout.

Delivery owns operational plans and applies for registered stacks. Applies
consume the exact encrypted saved plan; stacks marked `reviewed-plan` require
a human decision on that plan. Stack modes and prerequisites are declared in
`packages/ops-model/platform-policy.json`.

Delivery plans and applies `dockerhub` automatically. Operator-only stacks run locally through
`packages/homelab/scripts/tofu/tofu-stack.ts` with their existing authenticated
wrappers. They are not automated by Delivery or CI. The `asuswrt` stack also
requires connectivity to both the LAN and tailnet; see
[`asuswrt/README.md`](asuswrt/README.md).

## What's Managed

### Cloudflare

The stack's source is
[`packages/homelab-cdktn/src/stacks/cloudflare`](../../../homelab-cdktn/src/stacks/cloudflare):
`zones.ts` declares the zones, `platform.ts` the tunnel hostnames and cache
rules it takes from the platform model, `sjer-red.ts`, `ts-mc-net.ts` and
`domains.ts` the remaining application records, `baseline.ts` the shared
baseline and `buckets.ts` the R2 buckets.

A public hostname is declared once, in
[`platform-model.json`](../platform-model.json): cdk8s renders its
TunnelBinding and this stack its proxied CNAME to the tunnel, named
`<zone>_cname_<label>`. A static site's `immutablePrefixes` likewise become
its zone's static-asset cache rule (`StaticCache` in `static-cache.ts`). The
few declared hostnames and zones this stack deliberately renders differently
are listed in `platform.ts`, mirroring the debt allowlist of the both-sides
test. After changing the model or the domain registry, run
`bun run --cwd packages/homelab-cdktn synth` and commit the regenerated
`cloudflare/main.tf.json`; the stack reads neither file at plan time.

`scout-sign-in.ts` and `bsk-feedback.ts` each limit how often one address may
call a path. Our zones are on Cloudflare Free, which allows one such rule per
zone, matched by path alone and counted over ten seconds.

`ts-mc-net.ts` owns the DNS-only game aliases `mc.ts-mc.net` and
`minecraft.ts-mc.net`. Both target `ipv4.ddns.sjer.red` because the router
forwards game traffic over IPv4. Temporal maintains the address records.
Keep these aliases IPv4-only while Bedrock relies on those forwards.

`buckets.ts` owns the private R2 archive bucket `jerred-archives` and its
private counterpart for personal work archives, `pinterest-archives`. Each
bucket declaration prevents destruction; each lifecycle rule
removes only abandoned multipart uploads after seven days and never expires
completed archives. The `personal-archives-r2` entry in `cloudflare-tokens`
grants object read and write on only these two buckets. Retain
these declarations while the archives exist so ordinary stack applies preserve
their storage and access policy. `jerred-archives` stays on R2. Velero's
scheduled backups are the only backup. They are written to the Backblaze
`sjerred-velero` bucket, which the `backblaze` stack declares. The R2 `homelab`
bucket that held backups taken before that move is no longer managed and is
retired out-of-band, as is the unused `glitter-discord-corpus` bucket.

`buckets.ts` also owns the public download buckets `ts-mc` and `sjerred`
behind `storage.ts-mc.net` and `files.sjer.red`. Both prevent
destruction, keep `r2.dev` disabled, and only abort abandoned multipart uploads.
They also own the two custom domains, which create those DNS records. The
provider cannot import an existing `cloudflare_r2_custom_domain` and fails to
create one that already exists. To adopt another live domain, pull the state
and add an entry with only its identifying attributes. Then run a targeted
refresh-only apply against a local-backend copy so the API fills in the rest,
and confirm a full plan shows no changes before pushing that state. Write the
pulled state to a file inside the `op run` child, because `op run` masks
secret values, including the account ID, in the child's standard output.

`zones.ts` owns each existing zone and the per-zone files its
application-specific records.
The `DomainBaseline` construct (`domain-baseline.ts`), one per zone, owns
DNSSEC, Fastmail MX, DKIM, SPF, DMARC, TLS reporting, CAA, HTTPS/TLS/HSTS
settings, and certificate transparency monitoring, as root resources named
`<zone>_baseline_<name>`. It adopts previously implicit control-plane settings
with `import` blocks. In `baseline.ts`, `baselineMoves` preserves the state
addresses from before the baseline, and each construct's `moveIntoRoot` those
from the HCL module it replaced.

[`domain-registry.json`](../domain-registry.json) is the domain inventory and
MTA-STS policy source for both OpenTofu and Caddy, read at synthesis. Every
managed zone needs a registry entry: synthesis fails when the zones and the
registry differ. The Tunnel DNS coverage guard checks every zone's `mta-sts`
CNAME in the synthesized configuration.
Keep existing application records outside the baseline. Wildcard inbound MX does not authorize arbitrary subdomain senders.

Fastmail account onboarding precedes MX cutover: add each domain, preserve
existing addresses, add `root@domain`, and direct its catch-all to the existing
inbox. Keep `dmarc@sjer.red` able to receive aggregate DMARC and TLS reports.
Set `fastmailReady` only after confirming the domain in Fastmail. Until then,
the baseline preserves deny-all SPF and provisions no inbound MX. Prepared DKIM
selectors and policy hosts can deploy before account-side mail activation.

`mtaStsPublished` starts false while Caddy policy hosts and DNS deploy. Set it
true only after public HTTPS policy and SMTP STARTTLS verification. OpenTofu
checks the HTTPS status, exact body, and plain-text content type before creating
the discovery TXT; its revision is a hash of the shared policy. Caddy serves the
policy inline without an S3 bucket. Body-aware probes require HTTP 200 without
redirects. HSTS retains a one-day rollback window and excludes preload.

The account Bulk Redirect ruleset is also managed by OpenTofu. Its existing
`sjerred` and disabled `resume` list references retain their stable rule IDs;
the lists themselves remain external inputs. The two personal `.com` domains'
mail-policy hosts are excluded from the broad `sjerred` redirect so they can
reach the tunnel. The ruleset has `prevent_destroy` to guard replacement or
deletion while its declaration remains in the stack.

The CI Cloudflare token needs `SSL and Certificates Write` for CT alerting
and account-scoped `Mass URL Redirects Write` for the Bulk Redirect ruleset,
in addition to its existing DNS and zone settings permissions. Preserve existing
CT recipients with the explicit null `ct_alert_recipient` override; new alerts
deliver to the confirmed `root@sjer.red` inbox by default. The baseline keeps
the previously configured recipient on `better-skill-capped.com`. Cloudflare
provider 5.27.0 omits unchanged `enabled` on recipient-only updates even though
the API requires it. A recipient change triggers a create-before-destroy state
replacement: Create sends the full configuration and this provider's Delete
is a no-op, so alerts stay enabled. Recheck that contract when upgrading the
provider; do not replace the imported private-recipient resource. Registrar
auto-renew, transfer lock, privacy, and account MFA
remain operator checks because this stack does not own those settings.

Credential-free publication gate tests, on the synthesized configuration:

```bash
bun run --cwd packages/homelab-cdktn test src/cloudflare-baseline.test.ts
```

Scoped `cloudflare_api_token` resources live in the isolated
`cloudflare-tokens` state. The bootstrap token and legacy global API key remain
manual. A generated token value is exposed only as a sensitive handoff paired
with its existing 1Password rotation unit; an operator writes and proves that
handoff before revoking the superseded token.

The committed registry describes a distinct replacement for Woodpecker, the
Temporal audit worker, local `cf` tooling, cloudflare-operator, and DDNS. Each
entry records the active token ID it supersedes, readable permission names plus
their stable Cloudflare IDs, exact account or zone resources, and the existing
1Password field or JSON path. The Woodpecker and
Temporal entries deliberately split their currently shared credential. The
bootstrap identity must have API Tokens Read and Write; ordinary consumer
tokens do not receive token-administration permissions.

Set a token's `managed` field to `false` to retain its policy and handoff
metadata without creating a replacement. An omitted field defaults to `true`.
Set `s3_credential` to `true` on a token that an S3 client uses with R2. The
stack then also hands off the token id and the SHA-256 of its value to the
item's `CLOUDFLARE_R2_ACCESS_KEY_ID` and `CLOUDFLARE_R2_SECRET_ACCESS_KEY`
fields, each as its own rotation unit.
Only Woodpecker is enabled during the initial token-stack bootstrap; the other
consumers retain their existing credentials. Enable each remaining replacement
in a separate reviewed rollout. Disabling an already managed token plans its
deletion, so inspect the exact plan before changing that field.

### Discord

`discord/desired-state.json` is the checked-in allowlist of true bot
applications, expected application IDs, 1Password item references, and managed
settings. The stack (`packages/homelab-cdktn/src/stacks/discord.ts`) is
import-only. Each bot has its own
provider configuration and manages descriptions, install URLs, interaction
endpoints, role-connection URLs, and tags. Every application has
`prevent_destroy`; applications are never created or deleted by this stack.

Set `custom_install_url` only for a public bot. Discord allows no default
install link on a private application, so the plan succeeds and the apply
fails. Invite a private bot, such as Server Bridge, with an OAuth2 authorize
URL instead.

Bot tokens remain Developer Portal/1Password-managed. Userbots/selfbots, guild layout, commands, and bot-token rotation are intentionally outside this stack.

### OpenAI

The official `openai/openai` provider manages projects, imported organization
users, roles, permissions, certificates, rate limits, and spend controls. The
pinned `jianyuan/openai` companion is used only for project service accounts
because that resource returns the newly created key. The sensitive output pairs
that key with one or more existing 1Password rotation units for the
operator-controlled handoff. Existing projects carry their permanent import IDs;
every inference workload and environment has its own project and service
account, with a hard spend limit, a spend alert, and a model allowlist.
OpenAI subscription/Codex authentication is a separate boundary.

OpenAI rejects reads of a service account or model allowlist in an archived
project; the project itself and its spend alerts and limits stay readable.
OpenTofu refreshes every resource in state, including one a `removed` block
forgets. Before archiving a project in the dashboard, remove its service
accounts and model allowlist from desired state and apply that change;
otherwise every later plan fails until each unreadable resource is removed from
state.

Projects archived in the dashboard, which the stack forgets instead of
destroying:

| Desired-state key           | Project id                      |
| --------------------------- | ------------------------------- |
| `scout-beta`                | `proj_W3LLi8mKyuKdJkxou38TpHIR` |
| `scout-active-2026-09`      | `proj_3I9qDcL4Qvc82676p2g59DjA` |
| `scout-prod-active-2026-09` | `proj_CRibw9zX9kDaFnQzynYbKdIm` |

The stack is synthesized from `packages/homelab-cdktn/src/stacks/openai.ts`.
Both providers serve resource types that start with `openai_`: the official
one is the default for that prefix, and the companion keeps the local name
`openaikeys`, which only `openai_project_service_account` selects.

OpenAI spend limits and spend alerts use **cents**, including in the Terraform
provider: a $25 hard cap is `2500`, and a $10 alert is `1000`. The provider
passes alert threshold amounts to the API unchanged. Alerts notify recipients;
hard limits enforce the cap.

### Anthropic

The pinned `ippontech/anthropic` provider manages workspaces, members, and
imported API-key metadata. `anthropic/desired-state.json` records the $200 monthly
organization cap and the lower workspace caps for Hermes and developer desktop.
The `llm-gateway` workspace inherits the $200 organization cap. The
spend-limit API requires Claude Console early access. While
`anthropic_manage_spend_limits` is false, set and verify the desired amounts
in the Claude Console before using a new workspace key. Enable the setting
only after Anthropic confirms API access for the organization. OpenTofu then
adopts the caps for the same scopes and period, with destruction protection.

The provider's API-key resource is import-only and never returns
secret material, so invitations and rotated key creation remain documented
manual bootstrap steps. The committed key metadata records the existing
1Password rotation unit, including a JSON path when needed, that receives a
manually created replacement. Create a separate key inside each workspace,
record its nonsecret metadata and vault handoff in `anthropic/desired-state.json`,
and confirm usage is billed to its workspace before retiring its Default key.
Archived keys retain their ID, name, and status
without a vault rotation target. Destruction protection keeps this metadata
managed even after the credential has been retired. To stop managing a key,
remove it from desired state and forget it with `retire()` in the stack's
cdktn source (`packages/homelab-cdktn/src/stacks/anthropic.ts`), which writes
the `moved` plus `removed` pair; destroying it is blocked.

### Anthropic workload identity federation

The `anthropic-federation` stack registers the Talos cluster's service-account
token issuer with inline JWKS, because the issuer is not publicly reachable. It
creates one Anthropic service account and federation rule per workload, each
matching `system:serviceaccount:<namespace>:<kubernetes_service_account>` and
the `https://api.anthropic.com` token audience, and bound to that environment's
workspace. Federated pods hold no Anthropic secret. The apply writes each
workload's organization, rule, service account, and workspace IDs into a
dedicated 1Password item named by its `onepassword_item_title`, which CDK8s
syncs into the workload's namespace, so an apply needs no follow-up commit.

`anthropic-federation` is staged for Delivery `reviewed-plan` mode (kept at
`operator-only` in `platform-policy.json` during Phase 1 until the ServiceAccount,
1Password fields, and Claude Console admin federation rule are bootstrapped):
only `tofu-plan` and `tofu-apply` Jobs for this stack use the dedicated RBAC-less
`delivery-anthropic-federation-admin` ServiceAccount in `delivery-platform-jobs`
and mount its projected Anthropic-audience JWT (`600s` TTL) at
`/var/run/secrets/anthropic-federation-admin/token`. At runtime,
`delivery-stack.ts` exchanges that JWT via RFC 7523 (`POST /v1/oauth/token`) for
a short-lived `org:admin` `ANTHROPIC_AUTH_TOKEN` held only in memory for the
`tofu` child process (never logged, stored in state/plans, or exposed to other
stacks). The `anthropic_federation_issuer.cluster` resource sets
`prevent_destroy = true` so an unintended replacement cannot lock out admin
federation or live workloads sharing `homelab-talos`. When changing a workload's
account name, release the pod identity first, confirm all callers use it, then
approve and apply the exact rule. Each workspace's `monthly_spend_limit_cents`
defines its Claude Console cap. Keep
`anthropic_federation_manage_workspace_spend_limits` false while early access is
unconfirmed; run `bun packages/homelab/scripts/tofu/anthropic-spend-limit-probe.ts`
for a read-only capability check reporting each cap as `api-managed`,
`manually-verified`, or `unverified`.

If Delivery admin federation is ever broken (for example during an inline JWKS
signing-key rotation or after revoking the admin federation rule), recover by
running `tofu-stack.ts anthropic-federation apply` locally with an interactive
`ant auth login --scope org:admin` `ANTHROPIC_AUTH_TOKEN` and the stack's
machine `OP_SERVICE_ACCOUNT_TOKEN`. To revoke Delivery's admin authority
immediately without affecting inference workloads, disable or delete the
`delivery-anthropic-federation-admin` rule/service account in the Claude Console
and rotate `OP_SERVICE_ACCOUNT_TOKEN` in `anthropic-federation-tofu-credentials`.

### Google

The `google` stack creates one project per Gemini workload and environment.
Each project has a Gemini-only authorization key bound to a role-less service
account, request quotas, and Cloud Billing alerts on gross Gemini API spend.
The stack writes the key to the workload's dedicated 1Password item. Bump
`gemini_key_revision` to hand off the replacement before deleting the old key.

The `llm-gateway-prod` configuration proposes a $100 monthly Cloud Billing
alert budget and a separate $100 AI Studio spending ceiling for operator
review. Gemini's per-model request limits stay at the provider defaults.

Set and verify the cap from `google_gemini_spend_caps` in AI Studio before a
new workload uses its key. The pinned Google provider only manages alerts.
Without a GCP organization, the stack needs the operator's Application Default
Credentials to create projects. `google_billing_account_id` and
`google_quota_project_id` are unset until the billing account exists.

Read-only plans use the `tofu-plan-reader` service account (see
[Read-only plans of operator-only stacks](#read-only-plans-of-operator-only-stacks)).
After the apply that creates a new workload project, grant it
`roles/viewer`, `roles/serviceusage.apiKeysViewer`, and
`roles/cloudquotas.viewer` on that project; otherwise the next read-only plan
fails with a permission error on the new project.

See [Rotate LLM provider credentials](https://github.com/shepherdjerred/monorepo/blob/main/packages/docs/wiki/src/content/docs/how-to/rotate-provider-credentials.md)
for the operator steps, spend caps, and JWKS refresh.

### GitHub

The stack's source is
[`packages/homelab-cdktn/src/stacks/github.ts`](../../../homelab-cdktn/src/stacks/github.ts).

Repository settings for `shepherdjerred/monorepo` and the `shepherdjerred` profile-README repo:
public visibility and auto-delete branches on merge. `shepherdjerred` keeps native auto-merge enabled;
`monorepo` disables native auto-merge when `MERGE_RELEASE` is `active` and is **squash-only**
(`allow_squash_merge = true`, merge commits and rebase disabled), with the squashed commit's title taken from
the PR title and its body from the list of squashed commits.

Three branch rulesets separate merge authority on `monorepo`:

- `main` (`monorepo_main`): enforces linear history, squash-only PR merges, blocks deletion and
  non-fast-forward pushes, and requires `ci/merge-conflict` and `ci/code-review` (posted by
  Temporal's PR workflows). Under Merge-Train-First, `ci/woodpecker/pr/ci-complete` is intentionally
  omitted on `main`: full CI runs once per coalesced batch on `merge-train/*` and is enforced by
  the exclusive `shepherdjerred-merge` App before landing, while the App holds **no** bypass on
  `main`. Repository admins retain a PR-only bypass for reviewed control-plane recovery; direct
  pushes remain subject to the ruleset.
- `merge-writer` (`monorepo_merge_writer`): restricts `main` updates (`update = true`) with an
  exemption (`bypass_mode = "exempt"`) for the `shepherdjerred-merge` App (so GitHub's native
  stacked-PR `merge-async` API, which does not allow `bypass_rules: true`, can land verified stacks
  atomically while `monorepo_main` keeps zero App bypass) and a PR-only bypass for repository admins.
- `merge-train-refs` (`monorepo_merge_train_refs`): restricts creation, update, and deletion of
  `refs/heads/merge-train/*` and `refs/heads/merge-train-staging/*` exclusively to the
  `shepherdjerred-merge` App and repository admins.

### SeaweedFS

All S3 buckets on the self-hosted SeaweedFS instance, managed via the AWS provider with a custom S3 endpoint.
Includes static site buckets, application storage (scout), and the tofu state backend bucket itself.

The `homelab-tofu-state` bucket has `prevent_destroy = true` since it stores state for all tofu modules.

The stack's source is
[`packages/homelab-cdktn/src/stacks/seaweedfs.ts`](../../../homelab-cdktn/src/stacks/seaweedfs.ts).
It creates a bucket for every static site and bucket consumer in
[`platform-model.json`](../platform-model.json), named from there, and expires
each site's `immutablePrefixes`. Declaring a site or consumer in the model is
enough; a bucket has a line in the stack only for what the stack adds to it
(`prevent_destroy`, an `import`, a lifecycle). Buckets with no site or consumer
in the model (the state bucket, CI handoff, Delivery artifacts, workstation
archives) are declared in the stack alone. After changing either, run
`bun run --cwd packages/homelab-cdktn synth` and commit the regenerated
`seaweedfs/main.tf.json`. The landing and 404 pages seeded into
`public-sjer-red` stay in `seaweedfs/public/`, and those seeded into
`scout-desktop` (the `download.scout-for-lol.com` release host) in
`seaweedfs/scout-desktop/`; the stack reads each with `filemd5` and uploads it.
The `scout-desktop` bucket is protected and has no expiry: an operator
publishes `releases/<version>/...` objects (immutable) and the `stable.json`
and `beta.json` channel manifests (`no-cache`), and neither is seeded.

SeaweedFS lifecycle rules and the seed pages are `terraform_data` resources
whose `local-exec` provisioners call the AWS CLI with the deployment identity.
A plan never shows a provisioner's script, so a zero-change plan does not
cover one: `packages/homelab-cdktn/src/seaweedfs.test.ts` pins each script.

SeaweedFS stores these `Expiration` rules but does not enforce them: it has no
lifecycle worker, so a rule alone deletes nothing. The `seaweedfs-lifecycle-enforcer`
Temporal schedule enforces every Enabled prefix-and-days rule instead, reading
each bucket's live configuration (what this stack wrote) daily. It reports
candidates until its mode flag is `delete`; see
[Enforce SeaweedFS lifecycle expiry](../../../docs/wiki/src/content/docs/how-to/enforce-seaweedfs-lifecycle-expiry.md)
to read its report and enable deletes. Rules it cannot reproduce exactly (tag
filters, `Date`, versioning, transitions) are reported, never applied.

### Tailscale

The tailnet ACL policy (`tailscale_acl`): `tagOwners`, access rules, Tailscale SSH, and policy `tests`. Moves the tailnet from implicit allow-all (every device trusted) to deny-by-default — the account owner keeps full access, non-admin humans get only the published `*.ts.net` apps, and tagged/untrusted devices are denied by default.

The policy is the `TAILNET_POLICY` object in
[`packages/homelab-cdktn/src/stacks/tailscale-policy.ts`](../../../homelab-cdktn/src/stacks/tailscale-policy.ts).
Edit it there, run `bun run --cwd packages/homelab-cdktn synth`, and commit the
regenerated `tailscale/main.tf.json`. OpenTofu's `jsonencode` writes object keys
sorted, so key order in the object does not change the applied policy.

The stack also puts `tag:assistant` on Iris's Mac (`jobs`). Removing that
resource does not give the Mac its user identity back: it must sign in to
Tailscale again.

`tagOwners` is not written there. It has one entry per tag in
[`platform-model.json`](../platform-model.json) (`tailnet.tags`), owned by what
carries the tag: the operator alone for the default proxy tags, the operator
and admins for a tag a declared `tailnetServices` entry carries (proxies and
in-cluster `tsnet` sidecars sharing the operator OAuth client), and admins for
every other. To add a tag, declare it in the model; a rule that names an
undeclared tag fails synthesis.

Delivery uses the existing Kubernetes operator's Ingress proxy with
`tailscale.com/tags: tag:delivery`. The tag owners include `tag:k8s-operator`
so the existing operator can register that proxy. Tailnet access remains
admin-only; tagged workloads receive no access to Delivery.

Apply this stack's reviewed tag policy before creating the Delivery Ingress.
The stack's existing OAuth credentials manage the policy. Delivery needs
no separate OAuth client, admin API key, node credential or encrypted state
passphrase. Browser identity comes from the operator-managed proxy; machine
API credentials remain separate.

### \*arr

Radarr/Sonarr/Prowlarr configuration imported from the live instances. Quality profiles and custom formats are owned by Recyclarr, and Radarr/Sonarr indexers by Prowlarr's application sync — neither is in this stack.

### ArgoCD

Mints the `delivery`, `delivery-platform`, read-only `delivery-observer`,
`operator-run`, read-only `workstation`, and read-only `homelab-audit` ArgoCD
account tokens and writes each to its own 1Password item. Agent workstations
read the `workstation` token from `argocd-workstation-token` through toolkit;
the Temporal homelab audit reads `argocd-homelab-audit-token`. Both accounts
have API access only and ArgoCD's built-in `role:readonly`.
ArgoCD's chart owns the account registrations and RBAC;
reconcile that chart before applying a newly registered account's token.
The stack authenticates as the `tofu-argocd` account, which may only read and
issue tokens for those accounts. The account renews its own token; its first
token comes from a cluster administrator
(`argocd account generate-token --core --account tofu-argocd` inside
`argocd-server`), written straight into the `tofu-argocd-token` item. The stack
stays operator-run until Delivery Jobs have a 1Password write path. Delivery
consumes its token separately from its API machine credentials so OpenTofu
remains the token lifecycle owner.

### Apple (`apple` and `apple-portal`)

Apple Developer Team `63ZAG7X889` resources for all five monorepo Apple apps (`tasks-for-obsidian`, `tasknotes-macos`, `hkctl`, `macos-machine-vitals`, `scout-for-lol/packages/desktop`), synthesized from [`packages/homelab/src/apple-apps.json`](../apple-apps.json) through the in-repo [`terraform-provider-apple`](../../../terraform-provider-apple/) backed by the `.mise.toml`-pinned `asc` CLI. Split into unattended `.p8` API resources (`apple/README.md`) and interactive 2FA Developer Portal, CloudKit, and Xcode Cloud resources (`apple-portal/README.md`).

### Asus routers

The RT-AX88U Pro router and the RT-AX88U / RT-BE86U access points — system settings, DHCP static leases, port forwards, and wireless networks — through the in-repo [`terraform-provider-asuswrt`](../../../terraform-provider-asuswrt/), installed via a local filesystem mirror. Local-run only; see [`asuswrt/README.md`](asuswrt/README.md) for the device table, the import flow, and the wireless write-path caveats.

## Adding a New Domain

1. Add the domain to [`domain-registry.json`](../domain-registry.json).
2. In `packages/homelab-cdktn/src/stacks/cloudflare`, add its zone to
   `ManagedDomainSchema` and `zones()` in `zones.ts`. Its baseline follows
   from those two.
3. Declare its public hostnames and static sites in
   [`platform-model.json`](../platform-model.json); their tunnel CNAMEs and
   cache rule follow. Records the model does not describe go in `domains.ts`,
   following an existing zone such as `clauderon`.
4. Run `bun run --cwd packages/homelab-cdktn synth` and commit the regenerated
   `cloudflare/main.tf.json`.
5. Run `bun packages/homelab/scripts/tofu/tofu-stack.ts cloudflare plan` to
   verify the plan creates only the new domain's resources.

To import existing Cloudflare records into state, use [`cf-terraforming`](https://github.com/cloudflare/cf-terraforming).

## State Backend

State is stored in a self-hosted SeaweedFS S3 bucket
(`homelab-tofu-state`), split by module. The `anthropic`,
`anthropic-federation`, `apple`, `apple-portal`, `application-secrets`, `backblaze`,
`cloudflare-tokens`, `discord`, `dockerhub`, `dockerhub-tokens`, `google`,
and `openai` states enforce client-side AES-GCM encryption for
state and saved plans, with no plaintext fallback.

The seven plaintext states (`argocd`, `arr`, `asuswrt`, `cloudflare`,
`github`, `seaweedfs`, and `tailscale`) are deliberately unchanged. Migrating
one needs its own backup, migration, restore proof, and enforcement change;
do not add a fallback or flip enforcement casually in an unrelated provider
change.

OpenTofu state is authoritative for generated credential lifecycle, while
1Password is the runtime handoff. Treat a generated secret as write-once: do
not blindly retry a failed create. Inspect the encrypted state and intended
rotation unit first, then resume deliberately. Revoke the old credential only
after its consumer proves the replacement is active.
