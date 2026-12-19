---
title: Cluster PKI and CA rotation
description: Why the homelab's private CAs are root generations reviewed in Git, plus an issuing intermediate that rotates automatically, and how clients trust them through one bundle.
---

The homelab runs a private PKI for the mail broker's STARTTLS listener,
Temporal's PostgreSQL, and Delivery's image-refresh attestation endpoint. A CA
that never rotates is a trust anchor
nobody can replace safely, and replacing it is what the post-quantum
migration needs. The PKI is therefore built so that rotation is routine. The
issuing key changes automatically. A root changes through three small
reviewed steps, and during each step clients trust both the old and the new
root.

[`cluster-pki.ts`](https://github.com/shepherdjerred/monorepo/blob/aeb6ceb8a77cecaf432cd10e3016b9efc805e249/packages/homelab/src/cdk8s/src/resources/argo-applications/platform/cluster-pki.ts)
declares all of it.

```mermaid
flowchart TB
  accTitle: Homelab cluster PKI
  accDescr: A self-signed Issuer issues one root CA per generation listed in Git. The active generation's ClusterIssuer issues the homelab-issuing-ca intermediate, whose key rotates on every renewal. ClusterIssuer homelab-ca-issuer signs leaves from the intermediate. trust-manager copies every generation's root certificate into the homelab-ca-bundle ConfigMap in every namespace, and clients verify servers against that bundle.

  SS[Self-signed Issuer] -->|one per generation| ROOT["Root CA<br/>homelab-root-ca-&lt;id&gt;"]
  ROOT -->|active generation| INT["Intermediate<br/>homelab-issuing-ca<br/>key rotates on renewal"]
  INT --> CI["ClusterIssuer<br/>homelab-ca-issuer"]
  CI --> LEAF["Leaves<br/>leaf + intermediate"]
  ROOT -->|every listed generation| B["trust-manager Bundle<br/>homelab-ca-bundle"]
  B -->|ConfigMap ca.crt, every namespace| CLIENTS[Clients]
  LEAF -->|presented to| CLIENTS
```

## Why not just let cert-manager rotate the root

cert-manager can regenerate a CA's key on renewal (`rotationPolicy: Always`).
That alone breaks every client, for three reasons:

- cert-manager does not reissue leaves when their issuer's CA changes. Old
  leaves keep chaining to the old root until their own renewal.
- trust-manager distributes only the current contents of its sources. It
  keeps no history of the previous root, and it refuses a Bundle that reads
  its own output.
- Some clients read trust only when they start.

Keeping the old root trusted while the new one takes over needs something to
sequence the steps. The roots here are reviewed in Git instead of handed to a
controller. Anything that could change the cluster-wide trust anchors could
also add one.

## Two kinds of rotation

**The issuing intermediate rotates by itself.** `homelab-issuing-ca` lasts a
year and renews with a third of its life left. Every renewal generates a new
key. Clients never notice, for two reasons. They trust only roots. Each
server presents its own leaf together with the intermediate that signed it.
So an old leaf, signed by the previous intermediate, still verifies until
its own renewal moves it to the new one. A leaf lives 90 days, shorter than
the 122 days an intermediate remains valid after it is replaced, so no leaf
outlives the intermediate that signed it. `cluster-pki.test.ts` keeps the
lifetimes in that order.

**A root rotates through three reviewed changes.** A root lives three years,
and `HomelabRootCaRotationDue` fires a year before it expires. The
`HOMELAB_ROOT_CA_GENERATIONS` list is the set of roots clients trust, and
`HOMELAB_ACTIVE_ROOT_CA_GENERATION` names the one that signs the intermediate:

1. Append a generation. The bundle now carries the old and the new root, and
   nothing signs with the new one yet.
2. Make it active. cert-manager reissues the intermediate under the new
   root. New leaves chain to it, and existing leaves still chain to the old
   root, which stays in the bundle.
3. Remove the old generation once every leaf has been reissued.

Moving to another key algorithm, such as ML-DSA once cert-manager supports
it, is step 1 with a different `privateKey.algorithm`.

A root's key never rotates by itself (`rotationPolicy: Never`). If nobody
acts on the alert, cert-manager re-signs the same key before the root
expires. That extends the root's lifetime but keeps every client working.

## How clients trust the bundle

trust-manager writes the `homelab-ca-bundle` ConfigMap, key `ca.crt`, into
every namespace. It updates the ConfigMap within seconds of a root changing
and drops expired certificates. A client mounts the ConfigMap rather than a
copy of `ca.crt` from some leaf secret. That keeps its trust independent of
any one certificate, and it never mounts a private key.

During the move to this model the bundle also carries the two CAs from
before it: the ten-year `homelab-cluster-ca` and Temporal PostgreSQL's
namespace CA. Neither signs anything new. Both leave the bundle once every
leaf they signed has been reissued.

## Related

- [Mail SMTP TLS](/explanation/homelab/mail-smtp-tls/)
- [Temporal PostgreSQL's TLS identity](/explanation/temporal/postgresql-tls-identity/)
- [Alerts and incident history](/explanation/homelab/alerts/)
