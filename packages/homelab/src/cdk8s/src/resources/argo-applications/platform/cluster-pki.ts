import { JsonPatch, type Chart } from "cdk8s";
import { ConfigMap, Volume } from "cdk8s-plus-31";
import {
  Certificate,
  CertificateSpecPrivateKeyAlgorithm,
  CertificateSpecPrivateKeyRotationPolicy,
  CertificateSpecUsages,
  ClusterIssuer,
  Issuer,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/cert-manager.io.ts";
import { Bundle } from "@shepherdjerred/homelab/cdk8s/generated/imports/trust.cert-manager.io.ts";
import { TRUST_MANAGER_TRUST_NAMESPACE } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/platform/trust-manager.ts";
import { RENOVATE_VERIFICATION_NAMESPACE } from "homelab/src/renovate-verification-policy.ts";
import {
  HOMELAB_CA_BUNDLE,
  HOMELAB_CA_BUNDLE_FILE,
} from "@shepherdjerred/ops-model/kubernetes/homelab-ca.ts";

/*
 * The homelab cluster PKI. The wiki explanation "Cluster PKI and CA rotation"
 * describes the model; the how-to "Rotate the homelab root CA" is the
 * procedure.
 *
 *   root generation        self-signed, listed in HOMELAB_ROOT_CA_GENERATIONS
 *     └ homelab-issuing-ca  intermediate, its key rotates automatically
 *         └ leaves          issued through ClusterIssuer homelab-ca-issuer
 *
 * Clients trust only roots, which they read from the trust-manager Bundle
 * `homelab-ca-bundle`. Servers present leaf + intermediate, so an
 * intermediate rotation changes nothing a client trusts.
 */

export type RootCaGeneration = {
  /** Never reused: it names the root's Certificate, Secret and ClusterIssuer. */
  readonly id: string;
  readonly privateKey: {
    readonly algorithm: CertificateSpecPrivateKeyAlgorithm;
    readonly size: number;
  };
};

/**
 * Every root a client trusts, oldest first. A root rotation is three reviewed
 * changes, each gated on live evidence: append a generation, point
 * HOMELAB_ACTIVE_ROOT_CA_GENERATION at it, then delete the old entry.
 */
export const HOMELAB_ROOT_CA_GENERATIONS: readonly RootCaGeneration[] = [
  {
    id: "2026-12",
    privateKey: {
      algorithm: CertificateSpecPrivateKeyAlgorithm.ECDSA,
      size: 256,
    },
  },
];

/** The root generation that signs the issuing intermediate. */
export const HOMELAB_ACTIVE_ROOT_CA_GENERATION = "2026-12";

/**
 * A leaf must expire before the intermediate that signed it even when it is
 * issued just before that intermediate rotates, so the leaf duration stays
 * below the intermediate's renewBefore (cluster-pki.test.ts pins this).
 */
export const HOMELAB_PKI_LIFETIMES = {
  // 3 years. HomelabRootCaRotationDue fires a year before expiry. The key
  // never rotates by itself (rotationPolicy Never): a new key is a new
  // generation. If nobody rotates, cert-manager re-signs the same key 30
  // days before expiry, which every client keeps trusting.
  root: { duration: "26280h", renewBefore: "720h" },
  // 1 year, renewed with a third (2920h) left. rotationPolicy Always, so the
  // issuing key changes about every 8 months.
  issuing: { duration: "8760h", renewBefore: "2920h" },
  // 90 days, renewed with 30 days left.
  leaf: { duration: "2160h", renewBefore: "720h" },
} as const;

/** Which link of the chain a cert-manager object is; the sync waves use it. */
export const HOMELAB_PKI_TIER_LABEL = "homelab.sjer.red/pki-tier";
export type HomelabPkiTier = "root" | "issuing";

export const HOMELAB_CLUSTER_ISSUER_NAME = "homelab-ca-issuer";
export const HOMELAB_ISSUING_CA_SECRET = "homelab-issuing-ca";
export const HOMELAB_CLUSTER_TLS_CERTIFICATE_FILE = "tls.crt";
export const HOMELAB_CLUSTER_TLS_PRIVATE_KEY_FILE = "tls.key";

const SELF_SIGNED_ISSUER = "cert-manager-self-signed";

/**
 * Trust anchors from before the generation model, kept in the bundle until
 * every leaf they signed has been reissued under a generation root. The
 * 10-year `homelab-cluster-ca` and Temporal PostgreSQL's namespace CA have
 * stopped issuing leaves. The PostgreSQL CA's public certificate is pinned
 * here because trust-manager reads sources from its trust namespace.
 */
export const HOMELAB_LEGACY_CLUSTER_CA_SECRET = "homelab-cluster-ca";
export const HOMELAB_LEGACY_TEMPORAL_POSTGRES_CA_PEM = await Bun.file(
  new URL("legacy-temporal-postgresql-ca.pem", import.meta.url),
).text();
if (
  !HOMELAB_LEGACY_TEMPORAL_POSTGRES_CA_PEM.startsWith(
    "-----BEGIN CERTIFICATE-----",
  )
)
  throw new Error(
    "legacy-temporal-postgresql-ca.pem must hold one PEM certificate",
  );

export function homelabRootCaName(generation: RootCaGeneration): string {
  return `homelab-root-ca-${generation.id}`;
}

export function activeRootCaGeneration(): RootCaGeneration {
  const active = HOMELAB_ROOT_CA_GENERATIONS.find(
    (generation) => generation.id === HOMELAB_ACTIVE_ROOT_CA_GENERATION,
  );
  if (active === undefined)
    throw new Error(
      `Active root CA generation ${HOMELAB_ACTIVE_ROOT_CA_GENERATION} is not listed in HOMELAB_ROOT_CA_GENERATIONS`,
    );
  return active;
}

function tierLabels(tier: HomelabPkiTier): Record<string, string> {
  return { [HOMELAB_PKI_TIER_LABEL]: tier };
}

/** cert-manager ClusterIssuers are cluster-scoped; the chart is namespaced. */
function clusterIssuer(
  chart: Chart,
  options: { name: string; secretName: string; tier: HomelabPkiTier },
): void {
  const issuer = new ClusterIssuer(chart, `${options.name}-cluster-issuer`, {
    metadata: { name: options.name, labels: tierLabels(options.tier) },
    spec: { ca: { secretName: options.secretName } },
  });
  issuer.addJsonPatch(JsonPatch.remove("/metadata/namespace"));
}

function createRootCa(chart: Chart, generation: RootCaGeneration): void {
  const name = homelabRootCaName(generation);
  new Certificate(chart, `${name}-certificate`, {
    metadata: {
      name,
      namespace: TRUST_MANAGER_TRUST_NAMESPACE,
      labels: tierLabels("root"),
    },
    spec: {
      secretName: name,
      commonName: name,
      isCa: true,
      duration: HOMELAB_PKI_LIFETIMES.root.duration,
      renewBefore: HOMELAB_PKI_LIFETIMES.root.renewBefore,
      issuerRef: { name: SELF_SIGNED_ISSUER, kind: "Issuer" },
      privateKey: {
        algorithm: generation.privateKey.algorithm,
        size: generation.privateKey.size,
        rotationPolicy: CertificateSpecPrivateKeyRotationPolicy.NEVER,
      },
      usages: [CertificateSpecUsages.CERT_SIGN, CertificateSpecUsages.CRL_SIGN],
    },
  });
  clusterIssuer(chart, { name, secretName: name, tier: "root" });
}

/**
 * The issuing intermediate under the active root. Its key changes on every
 * renewal; the leaves it signed keep verifying because each server presents
 * the intermediate it was issued with, and clients trust only the root.
 */
function createIssuingCa(chart: Chart): void {
  const root = activeRootCaGeneration();
  new Certificate(chart, "homelab-issuing-ca-certificate", {
    metadata: {
      name: HOMELAB_ISSUING_CA_SECRET,
      namespace: TRUST_MANAGER_TRUST_NAMESPACE,
      labels: tierLabels("issuing"),
    },
    spec: {
      secretName: HOMELAB_ISSUING_CA_SECRET,
      commonName: HOMELAB_ISSUING_CA_SECRET,
      isCa: true,
      duration: HOMELAB_PKI_LIFETIMES.issuing.duration,
      renewBefore: HOMELAB_PKI_LIFETIMES.issuing.renewBefore,
      issuerRef: { name: homelabRootCaName(root), kind: "ClusterIssuer" },
      privateKey: {
        algorithm: root.privateKey.algorithm,
        size: root.privateKey.size,
        rotationPolicy: CertificateSpecPrivateKeyRotationPolicy.ALWAYS,
      },
      usages: [CertificateSpecUsages.CERT_SIGN, CertificateSpecUsages.CRL_SIGN],
    },
  });
}

/**
 * `homelab-ca-bundle`: a ConfigMap of that name with key `ca.crt` in every
 * non-excluded namespace, holding every listed root plus the legacy anchors.
 * `renovate-verification` is excluded because its ValidatingAdmissionPolicy
 * (`renovate-verification-requests.sjer.red`) restricts ConfigMaps in that
 * namespace to immutable `request.json` payloads owned by verification Jobs.
 * trust-manager re-renders the bundle within seconds of a source change and
 * drops expired certificates (`filterExpiredCertificates`).
 */
function createCaBundle(chart: Chart): void {
  const bundle = new Bundle(chart, "homelab-ca-bundle", {
    metadata: { name: HOMELAB_CA_BUNDLE },
    spec: {
      sources: [
        {
          secret: {
            name: HOMELAB_LEGACY_CLUSTER_CA_SECRET,
            key: HOMELAB_CLUSTER_TLS_CERTIFICATE_FILE,
          },
        },
        { inLine: HOMELAB_LEGACY_TEMPORAL_POSTGRES_CA_PEM },
        ...HOMELAB_ROOT_CA_GENERATIONS.map((generation) => ({
          secret: {
            name: homelabRootCaName(generation),
            key: HOMELAB_CLUSTER_TLS_CERTIFICATE_FILE,
          },
        })),
      ],
      target: {
        configMap: { key: HOMELAB_CA_BUNDLE_FILE },
        namespaceSelector: {
          matchExpressions: [
            {
              key: "kubernetes.io/metadata.name",
              operator: "NotIn",
              values: [RENOVATE_VERIFICATION_NAMESPACE],
            },
          ],
        },
      },
    },
  });
  bundle.addJsonPatch(JsonPatch.remove("/metadata/namespace"));
}

/** Projects the bundle for charts that build a PodSpec from the Kubernetes imports. */
export const HOMELAB_CA_BUNDLE_VOLUME_SOURCE = {
  configMap: {
    name: HOMELAB_CA_BUNDLE,
    items: [{ key: HOMELAB_CA_BUNDLE_FILE, path: HOMELAB_CA_BUNDLE_FILE }],
  },
};

/** The bundle as a cdk8s-plus Volume. */
export function homelabCaBundleVolume(
  chart: Chart,
  id: string,
  name = "homelab-ca",
): Volume {
  return Volume.fromConfigMap(
    chart,
    id,
    ConfigMap.fromConfigMapName(chart, `${id}-config-map`, HOMELAB_CA_BUNDLE),
    {
      name,
      items: {
        [HOMELAB_CA_BUNDLE_FILE]: { path: HOMELAB_CA_BUNDLE_FILE },
      },
    },
  );
}

export type HomelabIssuedCertificateOptions = {
  name: string;
  namespace: string;
  secretName: string;
  commonName: string;
  dnsNames: string[];
  annotations?: Record<string, string>;
  /** Labels cert-manager stamps on the issued Secret. */
  secretLabels?: Record<string, string>;
};

/** A leaf issued through `homelab-ca-issuer`. Clients trust the bundle. */
export function createHomelabIssuedCertificate(
  chart: Chart,
  id: string,
  options: HomelabIssuedCertificateOptions,
): Certificate {
  return new Certificate(chart, id, {
    metadata: {
      name: options.name,
      namespace: options.namespace,
      annotations: options.annotations,
    },
    spec: {
      secretName: options.secretName,
      ...(options.secretLabels === undefined
        ? {}
        : { secretTemplate: { labels: options.secretLabels } }),
      commonName: options.commonName,
      dnsNames: options.dnsNames,
      duration: HOMELAB_PKI_LIFETIMES.leaf.duration,
      renewBefore: HOMELAB_PKI_LIFETIMES.leaf.renewBefore,
      issuerRef: {
        name: HOMELAB_CLUSTER_ISSUER_NAME,
        kind: "ClusterIssuer",
      },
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

/**
 * The self-signed bootstrap Issuer, the root generations and their
 * ClusterIssuers, the issuing intermediate, `homelab-ca-issuer` and the trust
 * bundle. The Argo CD origin leaf also lives here so its CRD and issuer are
 * ready before issuance, independently of the Argo CD bootstrap.
 */
export function createClusterCertificateAuthority(chart: Chart): void {
  new Issuer(chart, "cert-manager-self-signed-issuer", {
    metadata: {
      name: SELF_SIGNED_ISSUER,
      namespace: TRUST_MANAGER_TRUST_NAMESPACE,
    },
    spec: { selfSigned: {} },
  });

  // Legacy 10-year root. It signs nothing new; it stays trusted (and its
  // key unchanged) until no leaf it signed is still in use.
  new Certificate(chart, "homelab-cluster-ca-certificate", {
    metadata: {
      name: HOMELAB_LEGACY_CLUSTER_CA_SECRET,
      namespace: TRUST_MANAGER_TRUST_NAMESPACE,
      labels: tierLabels("root"),
    },
    spec: {
      secretName: HOMELAB_LEGACY_CLUSTER_CA_SECRET,
      commonName: HOMELAB_LEGACY_CLUSTER_CA_SECRET,
      isCa: true,
      duration: "87600h",
      renewBefore: "720h",
      issuerRef: { name: SELF_SIGNED_ISSUER, kind: "Issuer" },
      privateKey: {
        algorithm: CertificateSpecPrivateKeyAlgorithm.ECDSA,
        size: 256,
        rotationPolicy: CertificateSpecPrivateKeyRotationPolicy.NEVER,
      },
      usages: [CertificateSpecUsages.CERT_SIGN, CertificateSpecUsages.CRL_SIGN],
    },
  });

  for (const generation of HOMELAB_ROOT_CA_GENERATIONS)
    createRootCa(chart, generation);
  createIssuingCa(chart);

  clusterIssuer(chart, {
    name: HOMELAB_CLUSTER_ISSUER_NAME,
    secretName: HOMELAB_ISSUING_CA_SECRET,
    tier: "issuing",
  });

  createCaBundle(chart);

  createHomelabIssuedCertificate(chart, "argocd-server-tls", {
    name: "argocd-server-tls",
    namespace: "argocd",
    secretName: "argocd-server-tls",
    commonName: "argocd-server.argocd.svc",
    // The tunnel controller uses the short Service name. The internal
    // blackbox probe uses the fully qualified Service name.
    dnsNames: [
      "argocd-server.argocd.svc",
      "argocd-server.argocd.svc.cluster.local",
    ],
    // Argo CD's settings informer lists only Secrets labelled part-of=argocd;
    // without the label the server ignores this leaf and keeps serving its
    // self-signed bootstrap certificate from argocd-secret.
    secretLabels: { "app.kubernetes.io/part-of": "argocd" },
  });
}
