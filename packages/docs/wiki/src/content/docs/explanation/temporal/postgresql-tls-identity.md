---
title: Temporal PostgreSQL's TLS identity
description: Why Temporal's PostgreSQL presents a cluster-PKI leaf, how clients verify it against the CA bundle, and how renewal and recovery work without restarts.
---

Temporal's PostgreSQL connection has always been encrypted. Until the
certificate described here existed, it could not be _verified_: the Zalando
[postgres-operator](https://github.com/zalando/postgres-operator) issues a
self-signed certificate per cluster whose Subject Alternative Names (SANs) do
not cover the Kubernetes Service or Pod DNS names, so a client had no
certificate it could check the server's hostname against. Every consumer
therefore ran with host verification disabled — TLS bought confidentiality on
the wire, not protection against a spoofed database endpoint.

[`resources/postgres/temporal-db-tls.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/postgres/temporal-db-tls.ts)
replaces the operator's self-signed certificate with a cert-manager-issued one
whose SANs cover every hostname a client might dial (the cluster service, its
namespaced and FQDN forms, and the single pod's equivalents). The Temporal
server and the schema migration Job verify it with host verification on.

## A leaf from the cluster PKI

The leaf `temporal-postgresql` is issued by `homelab-ca-issuer`, the
[cluster PKI's](/explanation/homelab/cluster-pki/) issuing intermediate. It
lives 90 days, renews with 30 left, and gets a new key on every renewal
(`rotationPolicy: Always`).

```mermaid
flowchart LR
  accTitle: Temporal PostgreSQL certificate issuance and trust
  accDescr: The cluster PKI's ClusterIssuer homelab-ca-issuer signs the rotating temporal-postgresql leaf that PostgreSQL presents together with the intermediate. trust-manager writes the cluster's root CAs into the homelab-ca-bundle ConfigMap, which the Temporal server and the schema migration Job trust.

  CI["ClusterIssuer<br/>homelab-ca-issuer"] -->|issues, key rotates every renewal| LEAF["Leaf<br/>temporal-postgresql"]
  LEAF -->|leaf + intermediate| PG[Zalando PostgreSQL]
  ROOTS["Cluster root CAs"] -->|trust-manager| B["ConfigMap<br/>homelab-ca-bundle"]
  B -->|trusted by| CLIENTS[Temporal server / schema Job]
  CLIENTS -->|verify-full| PG
```

An earlier design gave the database its own ten-year namespace CA. That kept
the leaf's rotation from breaking clients, but it left a second trust anchor
that could never rotate. With the cluster PKI, rotating any link (leaf,
intermediate or root) follows the same path as every other in-cluster
certificate.

## What ends up in the Secret

cert-manager writes `tls.crt` (leaf followed by the intermediate), `tls.key`
and `ca.crt` (the root) into `temporal-postgresql-tls`. PostgreSQL presents
`tls.crt`, so a client sees the whole chain up to the root it already trusts.
The Zalando `Postgresql` resource
([`resources/postgres/temporal-db.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/postgres/temporal-db.ts))
names this secret in `spec.tls`, with `caFile: ca.crt` for PostgreSQL's own
inbound verification.

Clients do not read this secret, which also holds PostgreSQL's private key.
The Temporal server and the schema migration Job trust `homelab-ca-bundle`
instead. Trusting `tls.crt` anywhere would be a bug: it would work until the
first leaf rotation, then fail with no code change to explain why.

## Renewal and recovery

Neither side needs a restart when anything in the chain changes:

- PostgreSQL reloads a changed certificate on its own. Spilo checks the TLS
  files every five minutes and runs `pg_ctl reload` when they change.
- The Temporal server's driver (lib/pq) reads the bundle on every new
  connection, and pooled connections live at most an hour.

A new leaf verifies as soon as PostgreSQL presents it, because its root is
already in the bundle. A root rotation adds the new root to the bundle before
anything is signed with it. If the cluster PKI itself must be rebuilt, follow
the cluster PKI's rotation procedure: the bundle must trust the new root
before `homelab-ca-issuer` signs with it.

## Related

- [Cluster PKI and CA rotation](/explanation/homelab/cluster-pki/)
- [Connect to a homelab database](/how-to/connect-to-a-homelab-database/)
- [Why Temporal](/explanation/temporal/overview/)
