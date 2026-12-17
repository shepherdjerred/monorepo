---
title: Temporal PostgreSQL's TLS identity
description: Why Temporal's PostgreSQL certificate is split into a stable CA and a rotating leaf, and how issuance, verification, renewal, and recovery work.
---

Temporal's server and schema migration Job verify PostgreSQL's hostname
against the cluster CA bundle. By default, the Zalando
[postgres-operator](https://github.com/zalando/postgres-operator) generates a
self-signed certificate whose Subject Alternative Names (SANs) lack the
Kubernetes Service and Pod DNS names that clients use.

[`resources/postgres/temporal-db-tls.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/postgres/temporal-db-tls.ts)
replaces the operator's self-signed certificate with a cert-manager-issued one
whose SANs cover the cluster service, its namespaced and FQDN forms, and the
pod's equivalent names.

## Why the leaf rotates independently

The first version of this certificate issued a single self-signed leaf and
had clients trust that same leaf as its own CA. That breaks the moment the
leaf rotates: cert-manager's `rotationPolicy: Always` generates a new private
key — and therefore a new self-signed certificate — on every renewal, but
PostgreSQL and its clients have no coordinated reload or restart wiring. For
some window after a rotation, one side would still be presenting or trusting
the old certificate while the other had already moved to the new one, and the
connection would fail outright rather than degrade.

The fix is the standard two-tier cert-manager pattern: a stable CA that
clients trust, and a leaf that PostgreSQL presents and that can rotate freely
because rotating it never changes what clients trust.

```mermaid
flowchart TB
  accTitle: Temporal PostgreSQL certificate issuance chain
  accDescr: The Temporal PostgreSQL CA signs the leaf certificate that PostgreSQL presents. The homelab CA bundle includes that CA, so the Temporal server and schema migration Job can verify the leaf.

  SS[Self-signed Issuer] -->|issues, key never rotates| CA[CA certificate<br/>temporal-postgresql-ca]
  CA -->|backs| CAI[CA Issuer<br/>temporal-postgresql-ca-issuer]
  CAI -->|issues, key rotates every renewal| LEAF[Leaf certificate<br/>temporal-postgresql]
  LEAF -->|presented by| PG[Zalando PostgreSQL]
  CA -->|included in| BUNDLE["ConfigMap<br/>homelab-ca-bundle"]
  BUNDLE -->|trusted by| CLIENTS["Temporal server<br/>and schema migration"]
```

- **`temporal-postgresql-ca`** — a `Certificate` with `isCA: true`, issued by
  the bootstrap self-signed `Issuer`. Its private key is pinned to
  `rotationPolicy: Never` and its duration is ten years. This is the actual
  trust anchor. The policy must be explicit: cert-manager's default flipped
  from `Never` to `Always` in v1.18, so an unset `rotationPolicy` here would
  silently regenerate this key — and therefore the certificate every leaf's
  `ca.crt` points at — on every renewal.
- **`temporal-postgresql-ca-issuer`** — an `Issuer` of kind `ca`, pointed at
  the CA certificate's secret. cert-manager signs every certificate it issues
  with that CA's key.
- **`temporal-postgresql`** — the leaf `Certificate`, issued by the CA issuer
  above rather than the self-signed issuer directly. Its key rotates on every
  renewal (`rotationPolicy: Always`), which is safe now because rotating it
  never invalidates what a client trusts.

## What PostgreSQL and its clients mount

cert-manager writes `tls.crt` (leaf certificate) and `tls.key` (leaf private
key) into `temporal-postgresql-tls` as usual, but because the leaf is issued
by a `ca`-typed Issuer, cert-manager also copies the **CA's** certificate into
that same secret as `ca.crt`. That third key is what stays constant across
leaf rotations — it does not change until the CA certificate itself is
reissued, which given its ten-year duration should be a rare, deliberate
event.

The Temporal server and schema migration Job mount the public trust bundle
from the `homelab-ca-bundle` ConfigMap. It includes `temporal-postgresql-ca`
and the cluster roots, so the clients can verify a leaf issued by either.
The PostgreSQL private key stays in its own Secret.
[Cluster PKI and CA rotation](/explanation/homelab/cluster-pki/) explains how
trust-manager distributes the bundle.

## Verification

- The leaf's `dnsNames` list every hostname a client might use to reach the
  cluster: the bare service name, its namespaced and fully-qualified forms,
  and the equivalent pod-DNS forms for the single StatefulSet replica
  (`temporal-postgresql-0.temporal-postgresql...`). A client that dials any of
  these validates the presented leaf and the matching hostname.
- The Zalando `Postgresql` resource
  ([`resources/postgres/temporal-db.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/postgres/temporal-db.ts))
  configures `spec.tls` to present the leaf and to trust `ca.crt` from the
  same secret for its own inbound verification needs (`caSecretName` /
  `caFile`).

## Recovery

If the PostgreSQL CA key changes, the bundle must include the replacement
CA before PostgreSQL presents its reissued leaf. Spilo checks the TLS files
every five minutes and runs `pg_ctl reload` when they change. The Temporal
server's lib/pq driver reads the bundle on each new connection, and pooled
connections live at most an hour.

## Related

- [Cluster PKI and CA rotation](/explanation/homelab/cluster-pki/)
- [Connect to a homelab database](/how-to/connect-to-a-homelab-database/)
- [Why Temporal](/explanation/temporal/overview/)
