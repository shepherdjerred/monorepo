---
title: Homelab control-plane access
description: Authentication contracts for private administrative UIs, APIs, CLIs, and CI cache clients.
---

Private network reachability does not grant mutation authority. Browser-facing
administrative surfaces require either verified Tailscale operator identity or
the `operator` username with a service-specific password from 1Password.
Automation uses separate bearer or signing keys.

| Surface                             | Operator access                                                                                                                                                             | Compatibility boundary                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Flags UI and management API         | Tailscale operator login (`flags.tailnet-1a49.ts.net`); `flags-auth` for machine                                                                                            | Port `7361` serves only `/healthz`, `/readyz`, `/v1/deployments/:catalog/:stage/snapshot`, `/v1/evaluate`, and their `/trpc` procedures credentiallessly to allowed consumer namespaces and rejects `Authorization`. Port `7360` requires verified Tailscale ingress proxy identity or `FLAGS_MACHINE_TOKEN`.                                                                                                         |
| Prometheus UI                       | `monitoring-api-auth` → `prometheus-basic-password`                                                                                                                         | Query, discovery, health, and metrics routes stay readable. Remote write and OTLP writes require the dedicated bearer token.                                                                                                                                                                                                                                                                                          |
| Alertmanager UI and silences        | `monitoring-api-auth` → `alertmanager-basic-password`                                                                                                                       | Alert reads and existing alert ingestion stay compatible. Creating, updating, or deleting a silence requires browser Basic auth or the dedicated bearer token.                                                                                                                                                                                                                                                        |
| Temporal UI                         | `temporal-external-auth` → `ui-basic-password`                                                                                                                              | The UI keeps its address and service port. Only its tailnet-facing HTTP route gains Basic auth.                                                                                                                                                                                                                                                                                                                       |
| Temporal CLI                        | `toolkit temporal …`                                                                                                                                                        | Toolkit brokers `api-token` from `temporal-external-auth` into only the Temporal process. In-cluster workers skip credential lookup and keep the raw namespace-local gRPC service.                                                                                                                                                                                                                                    |
| SeaweedFS Filer UI                  | `seaweedfs-filer-auth` → `basic-password`                                                                                                                                   | The tailnet hostname keeps its port and UI. Raw Filer HTTP and gRPC remain available only inside the SeaweedFS namespace; S3 credentials and endpoints do not change.                                                                                                                                                                                                                                                 |
| Charts console and registry         | Tailscale operator login (`charts.tailnet-1a49.ts.net`); `charts-basic-auth`                                                                                                | Browser UI and JSON catalog routes require verified Tailscale ingress identity. `GET /index.yaml` and `GET /charts/*.tgz` stay readable for Argo CD and Helm; `POST /api/charts` requires Basic auth (`charts-basic-auth`).                                                                                                                                                                                           |
| CI cache console                    | Tailscale operator login (`ci-cache.tailnet-1a49.ts.net`)                                                                                                                   | Browser dashboard and `/api/v1/*` inspection routes require verified Tailscale ingress identity; `/healthz`, `/readyz`, and `/metrics` remain open to in-cluster probes and Prometheus.                                                                                                                                                                                                                               |
| Agents control plane and dispatcher | Tailscale operator login (`agents.tailnet-1a49.ts.net`); scoped bearer tokens (`AGENTS_HUB_TOKEN`, `AGENTS_DEVICE_TOKEN`, `AGENTS_SERVICE_TOKEN`, `AGENTS_SCHEDULER_TOKEN`) | Browser routes require verified Tailscale operator identity; API callers present distinct per-scope bearer tokens (`hub`, `device`, `service`, `scheduler`). Outbound worker SSH runs over the `agents-dispatcher` Tailscale sidecar (`tag:agents-dispatcher`), which the tailnet ACL restricts to `autogroup:admin:22,2222` and denies cluster, server, and delivery ports.                                          |
| Iris on `jobs`                      | `tag:assistant`; `feeds-assistant-auth` and `artifacts-assistant-auth`                                                                                                      | The tailnet ACL lets the tagged Mac reach only `tag:k8s:443` and `tag:k8s:6443`, and denies SSH everywhere. It has no Tailscale login, so Feeds and Artifacts accept a limited token each: Feeds reads and marks entries; Artifacts reads, publishes and answers comments as Iris.                                                                                                                                    |
| Turbo remote cache                  | `toolkit turbo` via `TURBO_BINARY_PATH` (`ci-cache.tailnet-1a49.ts.net/v8/*`)                                                                                               | Requires `TURBO_TOKEN` bearer auth. [Trusted builds](#ci-cache-trust-domains) use `monorepo` and `TURBO_REMOTE_CACHE_SIGNATURE_KEY_TRUSTED`; pull-request builds use `monorepo-pull-request` (with copy-on-write read-through from `monorepo`) and `TURBO_REMOTE_CACHE_SIGNATURE_KEY_PR`. Developer machines broker credentials from Keychain/DPAPI and read `monorepo` read-only (`local:rw,remote:r`, 8 s timeout). |
| Gradle and sccache WebDAV           | None; CI only (`ci-cache.tailnet-1a49.ts.net/cache/` and `/sccache/`)                                                                                                       | [Trusted-build](#ci-cache-trust-domains) verify authenticates as `ci-main` with `GRADLE_BUILD_CACHE_WRITE_PASSWORD` (read-write). Pull-request-build verify uses `ci-pull-request` and `GRADLE_BUILD_CACHE_READ_PASSWORD` (read-only). `ci-cache` rejects writes from `ci-pull-request` and anonymous access.                                                                                                         |

The declarative boundaries live in the
[Flags deployment](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/flags/index.ts),
[monitoring gateways](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/argo-applications/observability/monitoring-auth-gateways.ts),
[Temporal external gateway](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/temporal/external-auth.ts),
[SeaweedFS application](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/argo-applications/storage/seaweedfs.ts),
[Charts deployment](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/charts/index.ts),
[CI cache deployment](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/ci-cache/index.ts),
[Agents deployment](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/agents/index.ts),
[Agents server auth config](https://github.com/shepherdjerred/monorepo/blob/main/packages/agents/src/server/config.ts),
[Tailscale ACL policy](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/tofu/tailscale/main.tf.json),
and [Turbo cache policy](https://github.com/shepherdjerred/monorepo/blob/main/packages/woodpecker-config-extension/src/pipeline/turbo-cache.ts).
The Gradle and `sccache` WebDAV users are declared in
`packages/woodpecker-config-extension/src/pipeline/gradle-build-cache.ts` and
`packages/woodpecker-config-extension/src/pipeline/sccache-webdav.ts`.

The browser passwords do not authorize service automation. The bearer and
signing fields do not belong in browser password managers, shell history, or
command arguments.

## CI cache trust domains

[`cacheTrustDomain`](https://github.com/shepherdjerred/monorepo/blob/main/packages/woodpecker-config-extension/src/pipeline/cache-trust-domain.ts)
assigns each CI build one domain from the forge-reported author, sender, and
fork flag. [Why owner pull requests are trusted, and the accepted risk](/explanation/ci-pipeline-shape/#owner-pull-requests-share-mains-build-cache).

| Build                                                                                                 | Domain                         | Source cache             |
| ----------------------------------------------------------------------------------------------------- | ------------------------------ | ------------------------ |
| Push or manual run on `main`                                                                          | Trusted                        | `woodpecker-source-main` |
| Same-repository pull request or canary benchmark; author and sender each `shepherdjerred` or `derrej` | Trusted                        | `woodpecker-source-main` |
| Pull request with `renovate[bot]` as author or sender                                                 | Pull-request                   | `woodpecker-source-pr`   |
| Pull request or canary benchmark with `long-summer-intern[bot]` as author or sender                   | Pull-request                   | `woodpecker-source-pr`   |
| Credentialless hosted automation (Renovate before exact-head approval)                                | Pull-request; no cache grant   | None                     |
| Fork pull request, or any account outside the CI allowlist                                            | Refused before any step exists | None                     |

- The trusted accounts are `CACHE_TRUSTED_ACTORS`, a list separate from the CI
  allowlist (`OWNER_CONTROLLED_ACTORS`).
- The sender is the account that produced the event, not the pusher of the head
  commit; Woodpecker does not report the pusher. A restart copies the original
  author and sender.
- A manual run records no sender; its author alone decides.
- Every step of a trusted build that uses the remote cache holds `TURBO_TOKEN`,
  `TURBO_REMOTE_CACHE_SIGNATURE_KEY_TRUSTED`, and, for Gradle and `sccache`,
  the `ci-main` write password.
- The source cache mounts only when its performance flag is on.

## Related

- [Configuration layers](/explanation/homelab/configuration/)
- [Operate feature flags and check the inventory](/how-to/check-flag-inventory/)
- [Why Temporal](/explanation/temporal/overview/)
