---
title: Temporal PostgreSQL's TLS identity
description: Why Temporal's PostgreSQL presents a cluster-PKI leaf, how clients verify it against the CA bundle, and how renewal and recovery work without restarts.
---

The Temporal server and schema migration Job verify PostgreSQL's hostname
against the cluster CA bundle. By default, the Zalando
[postgres-operator](https://github.com/zalando/postgres-operator) issues a
self-signed certificate whose Subject Alternative Names (SANs) omit the
Kubernetes Service and Pod DNS names that clients use.

[`resources/postgres/temporal-db-tls.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/postgres/temporal-db-tls.ts)
replaces the operator's self-signed certificate with a cert-manager-issued one
whose SANs cover the cluster service, its namespaced and FQDN forms, and the
pod's equivalent names.

## A leaf from the cluster PKI

The `homelab-ca-issuer` ClusterIssuer signs the `temporal-postgresql` leaf
using the [cluster PKI's](/explanation/homelab/cluster-pki/) issuing
intermediate. The leaf lives 90 days, renews with 30 days left, and gets a new key on every renewal
(`rotationPolicy: Always`).

```mermaid
flowchart TB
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

cert-manager writes `tls.crt` (the leaf followed by the intermediate), the
private key `tls.key`, and its CA output `ca.crt` into `temporal-postgresql-tls`.
PostgreSQL presents `tls.crt`, and clients complete the chain using the root
from the bundle. cert-manager chooses `ca.crt` from the chain information
available to the issuer.
The Zalando `Postgresql` resource
([`resources/postgres/temporal-db.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/postgres/temporal-db.ts))
names this secret in `spec.tls`, with `caFile: ca.crt` for PostgreSQL's own
inbound verification.

The Temporal server and schema migration Job mount only
`homelab-ca-bundle`, which keeps trust independent of leaf renewals and
keeps PostgreSQL's private key on the server.

## Renewal and recovery

Neither side needs a restart when anything in the chain changes:

- PostgreSQL reloads a changed certificate on its own. Spilo checks the TLS
  files every five minutes and runs `pg_ctl reload` when they change.
- The Temporal server's driver (lib/pq) reads the bundle on every new
  connection, and pooled connections live at most an hour.

A root rotation must distribute the new root before `homelab-ca-issuer`
signs with it. Before retiring the old anchor, verify the chain PostgreSQL
actually serves against the new root using a fresh TLS connection.

## Related

- [Cluster PKI and CA rotation](/explanation/homelab/cluster-pki/)
- [Connect to a homelab database](/how-to/connect-to-a-homelab-database/)
- [Why Temporal](/explanation/temporal/overview/)
