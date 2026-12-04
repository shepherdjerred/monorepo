---
title: Rotate the homelab root CA
description: Replace a homelab root CA generation, or change its key algorithm, in three reviewed changes while clients trust both roots.
---

Use this when `HomelabRootCaRotationDue` fires, when a root key must be
replaced, or when the PKI moves to a new key algorithm. The
[cluster PKI explanation](/explanation/homelab/cluster-pki/) covers why it
takes three steps.

Each step is its own pull request. Merge a step only after the previous
step's check passes.

## 1. Add the new generation

Append an entry to `HOMELAB_ROOT_CA_GENERATIONS` in
`packages/homelab/src/cdk8s/src/resources/argo-applications/platform/cluster-pki.ts`.
Use the current year and month as the `id`, and set `privateKey` for the new
algorithm if it changes. Leave `HOMELAB_ACTIVE_ROOT_CA_GENERATION` alone.

After `cluster-platform/prod` deploys, check that the bundle holds both roots:

```bash
kubectl -n default get configmap homelab-ca-bundle -o jsonpath='{.data.ca\.crt}' \
  | openssl crl2pkcs7 -nocrl -certfile /dev/stdin \
  | openssl pkcs7 -print_certs -noout
```

Seerr restarts on its own when the bundle changes. Wait until its pod shows
a restart after the bundle update before you continue.

## 2. Make it active

Set `HOMELAB_ACTIVE_ROOT_CA_GENERATION` to the new `id`. cert-manager
reissues `homelab-issuing-ca` under the new root. Leaves move to it as they
renew, within 60 days. To move them now, renew each leaf issued by
`homelab-ca-issuer`:

```bash
kubectl get certificate -A -o json \
  | jq -r '.items[] | select(.spec.issuerRef.name=="homelab-ca-issuer") | "\(.metadata.namespace) \(.metadata.name)"' \
  | while read -r ns name; do cmctl renew -n "$ns" "$name"; done
```

Check that every leaf's `ca.crt` is the new root:

```bash
kubectl get certificate -A -o json \
  | jq -r '.items[] | select(.spec.issuerRef.name=="homelab-ca-issuer") | "\(.metadata.namespace) \(.spec.secretName)"' \
  | while read -r ns secret; do
      printf '%s/%s ' "$ns" "$secret"
      kubectl -n "$ns" get secret "$secret" -o jsonpath='{.data.ca\.crt}' | base64 -d \
        | openssl x509 -noout -subject
    done
```

## 3. Remove the old generation

Delete the old entry from `HOMELAB_ROOT_CA_GENERATIONS`. After
`cluster-platform/prod` deploys, the bundle holds only the new root. The old
root's Certificate, ClusterIssuer and Secret stay in the cluster because
cluster-platform does not prune. Delete those three objects by name.

## Related

- [Cluster PKI and CA rotation](/explanation/homelab/cluster-pki/)
- [Mail SMTP TLS](/explanation/homelab/mail-smtp-tls/)
