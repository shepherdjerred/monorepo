---
title: Mail SMTP TLS
description: Why internal SMTP callers verify STARTTLS on mail.mail.svc.cluster.local:25 against the homelab CA bundle before outbound Fastmail relay.
---

Internal SMTP workloads submit mail to `@shepherdjerred/mail` on
`mail.mail.svc.cluster.local:25` over `STARTTLS` validated against
the cluster CA bundle `homelab-ca-bundle`.

First-party TypeScript services submit structured messages over HTTP on `:7371`
(the typed client `@shepherdjerred/mail/sender`, or REST `/v1/messages` for
callers not yet moved). Three workloads speak SMTP instead: Alertmanager's
`mail-fallback` receiver, XenForo (`storm-forum`), and Seerr. Requiring
verified `STARTTLS` lets every SMTP caller authenticate without sending
credentials in cleartext, before `@shepherdjerred/mail` relays queued mail over
`[smtp.fastmail.com]:587`.

## Why callers trust the cluster PKI

`@shepherdjerred/mail` runs in namespace `mail`, while its SMTP callers live in
`prometheus`, `storm-forum` (and `storm-forum-beta`), and `media`.
A self-signed leaf certificate that acts as its own trust anchor breaks callers
the first time the leaf rotates. `cert-manager`'s `rotationPolicy: Always` mints
a new key, `tls.crt` changes, and cross-namespace clients have no coordinated
reload against the broker.

The [cluster PKI](/explanation/homelab/cluster-pki/) avoids that coupling.
`ClusterIssuer` `homelab-ca-issuer` signs the rotating `mail-smtp-tls` leaf,
and every caller trusts the roots in the `homelab-ca-bundle` ConfigMap that
trust-manager writes into its namespace. Callers never trust `tls.crt` or a
copy of one CA.

```mermaid
flowchart TB
  accTitle: Mail SMTP certificate issuance and trust
  accDescr: ClusterIssuer homelab-ca-issuer signs the rotating mail-smtp-tls leaf presented by Mail on port 25 STARTTLS. trust-manager copies the cluster's root CAs into the homelab-ca-bundle ConfigMap in every namespace, which Alertmanager, XenForo and Seerr trust before Mail relays outbound over smtp.fastmail.com:587.

  CI["ClusterIssuer<br/>homelab-ca-issuer"] -->|issues, key rotates| LEAF["Mail SMTP leaf<br/>mail-smtp-tls"]
  ROOTS["Cluster root CAs"] -->|trust-manager| TRUST["ConfigMap<br/>homelab-ca-bundle"]
  LEAF -->|"STARTTLS on :25"| MAIL["@shepherdjerred/mail<br/>mail.mail.svc.cluster.local:25"]
  TRUST --> CALLERS["Alertmanager · XenForo · Seerr"]
  CALLERS -->|"AUTH over STARTTLS"| MAIL
  MAIL -->|"Submission :587"| FM["[smtp.fastmail.com]:587"]
```

[`cluster-pki.ts`](https://github.com/shepherdjerred/monorepo/blob/aeb6ceb8a77cecaf432cd10e3016b9efc805e249/packages/homelab/src/cdk8s/src/resources/argo-applications/platform/cluster-pki.ts)
owns the CAs, `homelab-ca-issuer` and the bundle.
[`mail-smtp.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/mail/mail-smtp.ts)
issues `mail-smtp-tls` for `mail.mail.svc.cluster.local`, and
[`mail/index.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/mail/index.ts)
mounts it on the broker and configures outbound relay to
`[smtp.fastmail.com]:587`
([`relay.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/mail/src/server/relay.ts)).

## How each caller trusts the bundle

Every `:25` caller validates `mail.mail.svc.cluster.local` against the bundle
through its runtime's TLS store before sending `PLAIN` or `LOGIN` credentials.
Each also picks up a changed bundle without anyone restarting it:

- **Alertmanager (`mail-fallback`)**: Go's SMTP client refuses `PLAIN` on
  cleartext connections.
  [`prometheus.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/argo-applications/observability/prometheus.ts)
  mounts the bundle through `alertmanagerSpec.configMaps`, sets
  `smtp_require_tls: true`, and pins `server_name`. Alertmanager builds the
  TLS configuration for each notification, so it reads the current file every
  time.
- **XenForo (`storm-forum`)**: PHP's `openssl.cafile` points at the mounted
  bundle and `openssl.capath` at the system store
  ([`runtime/php.ini`](https://github.com/shepherdjerred/monorepo/blob/main/packages/storm-forum/runtime/php.ini)).
  OpenSSL loads both on every handshake, and `RequiredStartTlsTransport`
  refuses cleartext authentication.
- **Seerr**: Node.js keeps its Mozilla root bundle for public HTTPS and adds
  the cluster roots through `NODE_EXTRA_CA_CERTS`, which Node reads only at
  start. The container therefore starts Node on a copy of the bundle, and its
  liveness probe fails once the mounted bundle differs from that copy. Kubelet
  then restarts the container, and the new process loads the current roots
  ([`seerr.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/torrents/seerr.ts)).

## Why Prometheus syncs after the cluster PKI

Alertmanager mounts the bundle non-optionally. Making that mount optional would
let the pod start without its trust anchors and hide the fault until
`mail-fallback` tried to send during an incident.

Delivery orders Prometheus after `cluster-platform`, which declares the
trust bundle. Temporal follows Prometheus so its `ServiceMonitor` resources
can find the CRDs. See [the catalog edges](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/catalog/catalog-edges.ts).

## Certificate renewal without pod restarts

`TlsCertificateLoader` in
[`tls-loader.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/mail/src/server/tls-loader.ts)
reloads `mail-smtp-tls` without restarting the `mail` pod. On each `STARTTLS`
upgrade in
[`smtp-server.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/mail/src/server/smtp-server.ts),
the loader `stat`s the mounted `tls.crt` and `tls.key` files and reuses cached
X.509 material while their `mtime`, `ctime`, inode, and byte size match.

When `cert-manager` renews `mail-smtp-tls` 30 days before expiry and kubelet
atomically updates the mounted secret projection, the next `STARTTLS` handshake
reads the new PEM pair and updates the certificate-expiry metric in place.
The new leaf can carry a new intermediate. Callers trust only the roots, so a
leaf or intermediate renewal changes nothing they need.

## Related

- [Alerts and incident history](/explanation/homelab/alerts/)
- [Cluster PKI and CA rotation](/explanation/homelab/cluster-pki/)
- [Temporal PostgreSQL's TLS identity](/explanation/temporal/postgresql-tls-identity/)
