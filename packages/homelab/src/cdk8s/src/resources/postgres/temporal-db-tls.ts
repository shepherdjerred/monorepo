import type { Chart } from "cdk8s";
import {
  HOMELAB_CLUSTER_ISSUER_NAME,
  HOMELAB_PKI_LIFETIMES,
} from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/platform/cluster-pki.ts";
import {
  Certificate,
  CertificateSpecPrivateKeyAlgorithm,
  CertificateSpecPrivateKeyRotationPolicy,
  CertificateSpecUsages,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/cert-manager.io.ts";

export const TEMPORAL_POSTGRES_TLS_SECRET = "temporal-postgresql-tls";
export const TEMPORAL_POSTGRES_TLS_CERTIFICATE_FILE = "tls.crt";
export const TEMPORAL_POSTGRES_TLS_PRIVATE_KEY_FILE = "tls.key";
// cert-manager writes the chain's root into the leaf secret as `ca.crt`.
// Only PostgreSQL's own `spec.tls.caFile` reads it; clients trust the cluster
// CA bundle instead and never mount this secret, which holds the key.
export const TEMPORAL_POSTGRES_TLS_CA_FILE = "ca.crt";
export const TEMPORAL_POSTGRES_TLS_SERVER_NAME =
  "temporal-postgresql.temporal.svc.cluster.local";

const POSTGRES_DNS_NAMES = [
  "temporal-postgresql",
  "temporal-postgresql.temporal",
  "temporal-postgresql.temporal.svc",
  TEMPORAL_POSTGRES_TLS_SERVER_NAME,
  "temporal-postgresql-0.temporal-postgresql",
  "temporal-postgresql-0.temporal-postgresql.temporal",
  "temporal-postgresql-0.temporal-postgresql.temporal.svc",
  "temporal-postgresql-0.temporal-postgresql.temporal.svc.cluster.local",
];

export function createTemporalPostgreSQLCertificate(chart: Chart) {
  return new Certificate(chart, "temporal-postgresql-certificate", {
    metadata: {
      name: "temporal-postgresql",
      annotations: { "argocd.argoproj.io/sync-wave": "-3" },
    },
    spec: {
      secretName: TEMPORAL_POSTGRES_TLS_SECRET,
      commonName: TEMPORAL_POSTGRES_TLS_SERVER_NAME,
      dnsNames: POSTGRES_DNS_NAMES,
      duration: HOMELAB_PKI_LIFETIMES.leaf.duration,
      renewBefore: HOMELAB_PKI_LIFETIMES.leaf.renewBefore,
      // The cluster PKI's issuing intermediate. Temporal trusts the cluster CA
      // bundle, and Spilo reloads a changed certificate within five minutes.
      issuerRef: { name: HOMELAB_CLUSTER_ISSUER_NAME, kind: "ClusterIssuer" },
      privateKey: {
        algorithm: CertificateSpecPrivateKeyAlgorithm.ECDSA,
        size: 256,
        rotationPolicy: CertificateSpecPrivateKeyRotationPolicy.ALWAYS,
      },
      usages: [
        CertificateSpecUsages.SERVER_AUTH,
        CertificateSpecUsages.DIGITAL_SIGNATURE,
        CertificateSpecUsages.KEY_ENCIPHERMENT,
      ],
    },
  });
}
