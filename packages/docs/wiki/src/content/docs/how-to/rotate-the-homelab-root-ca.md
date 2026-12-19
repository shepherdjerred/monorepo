---
title: Rotate the homelab root CA
description: Replace a homelab root CA in three reviewed changes while clients trust both generations.
---

Rotate the root when `HomelabRootCaRotationDue` fires, when its key needs
replacement, or when changing its key algorithm. Use a separate pull request
for each step. Record the deployed revision and its verification in the next
pull request before merging it.

## Add the new generation

Append a unique month-based ID to `HOMELAB_ROOT_CA_GENERATIONS` in
`packages/homelab/src/cdk8s/src/resources/argo-applications/platform/cluster-pki.ts`.
Set its `privateKey` to the desired algorithm and leave
`HOMELAB_ACTIVE_ROOT_CA_GENERATION` pointing at the current generation.

After `cluster-platform/prod` reconciles, confirm the new root Certificate
is ready and the `homelab-ca-bundle` Bundle is synced. Export the new root's
public certificate from its current Ready CertificateRequest in
`cert-manager`. Set `pki_root_request` to that request's name and
`pki_new_root_pem` to the local file path.

```bash
kubectl -n cert-manager get certificaterequest "$pki_root_request" \
  -o jsonpath='{.status.certificate}' \
  | openssl base64 -d -A > "$pki_new_root_pem"
openssl x509 -in "$pki_new_root_pem" -noout -sha256 -fingerprint
```

Compare the fingerprints of both approved roots with the certificates in
the mounted `ca.crt` of every consumer. Confirm each workload has loaded the
overlap bundle, including Seerr's automatic restart, and that clients still
verify the currently served chain on fresh connections.

## Activate the new generation

Change `HOMELAB_ACTIVE_ROOT_CA_GENERATION` to the new ID. After reconciliation,
confirm the reissued `homelab-issuing-ca` intermediate verifies against the
new root. Inventory the leaf Certificates and their served endpoints.

```bash
kubectl get certificates -A -o json \
  | jq -r '.items[] | select(.spec.issuerRef.kind == "ClusterIssuer"
      and .spec.issuerRef.name == "homelab-ca-issuer")
      | [.metadata.namespace, .metadata.name, (.spec.dnsNames | join(", "))] | @tsv'
```

Existing leaves renew on their own schedules. To expedite an individual leaf,
run `cmctl renew -n "$pki_namespace" "$pki_certificate"` with its reviewed
namespace and certificate name after the new intermediate is ready.

From a client network that can reach each endpoint, verify a fresh TLS
handshake using only `$pki_new_root_pem` for trust. For SMTP STARTTLS, set
`pki_host` to `mail.mail.svc.cluster.local` and run the following command.

```bash
openssl s_client -starttls smtp -connect "${pki_host}:25" \
  -servername "$pki_host" -verify_hostname "$pki_host" \
  -CAfile "$pki_new_root_pem" -no-CApath -no-CAstore \
  -verify_return_error </dev/null
```

For Temporal PostgreSQL, use `temporal-postgresql.temporal.svc.cluster.local`,
port 5432, and `-starttls postgres`. For Delivery image-refresh attestation
when deployed, use `delivery-attestation.delivery.svc.cluster.local`, port
7354, and omit `-starttls`.
Probe each serving replica and confirm the actual client flows succeed.
Keep both roots until every affected endpoint presents a chain that
verifies by hostname against the new root alone. Record those results and
the rollout revision in the retirement pull request.

## Remove the old generation

Recheck the endpoint inventory and the new-root-only handshakes before
merging. Remove the old entry from `HOMELAB_ROOT_CA_GENERATIONS`. After
`cluster-platform/prod` reconciles, confirm each consumer's mounted bundle
has exactly the remaining declared roots by fingerprint. Repeat the fresh
handshakes and client flow checks.

If obsolete Certificates, ClusterIssuers, or Secrets remain after release,
review the exact candidates against the owning app's deployed inventory and
current references. Use the normal release and approved cleanup for that
owner. Root-owned pruning uses `release-root` at the exact deployed revision.

## Related

- [Cluster PKI and CA rotation](/explanation/homelab/cluster-pki/)
- [Cut a homelab release](/how-to/cut-a-homelab-release/)
