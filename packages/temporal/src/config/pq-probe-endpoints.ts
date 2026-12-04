import { domainRegistry } from "homelab/src/domain-registry.ts";
import {
  CI_NODE_INTERNAL_IP,
  PROD_NODE_INTERNAL_IP,
} from "homelab/src/node-addresses.ts";
import {
  PqProbeEndpointSchema,
  type PqProbeEndpoint,
} from "#shared/pq-probe/types.ts";

/**
 * The post-quantum key-exchange expectations the `pq-key-exchange-probe`
 * Schedule enforces. This is reviewed repository data, not environment: an
 * endpoint's expectation changes only through a PR that also fixes or retires
 * what made it classical. The audit behind it is AI-1259; the guard is AI-1268.
 *
 * The probe measures the group the worker's Node negotiates when it offers its
 * default PQ-first list, so a `post-quantum` endpoint regresses when its server
 * (or a proxy in front of it) stops selecting a hybrid group.
 */
const POST_QUANTUM_ENDPOINTS: readonly PqProbeEndpoint[] = [
  // Cloudflare's edge terminates every public zone apex.
  ...Object.keys(domainRegistry.domains).map((domain): PqProbeEndpoint => ({
    id: domain,
    host: domain,
    port: 443,
    protocol: "tls",
    expectation: "post-quantum",
  })),
  {
    id: "arcade.sjer.red",
    host: "arcade.sjer.red",
    port: 443,
    protocol: "tls",
    expectation: "post-quantum",
  },
  {
    id: "kube-apiserver-torvalds",
    host: PROD_NODE_INTERNAL_IP,
    port: 6443,
    protocol: "tls",
    expectation: "post-quantum",
  },
  {
    id: "talos-api-torvalds",
    host: PROD_NODE_INTERNAL_IP,
    port: 50_000,
    protocol: "tls",
    expectation: "post-quantum",
  },
  {
    id: "talos-api-liskov",
    host: CI_NODE_INTERNAL_IP,
    port: 50_000,
    protocol: "tls",
    expectation: "post-quantum",
  },
  {
    id: "mail-smtp",
    host: "mail.mail.svc",
    port: 25,
    protocol: "smtp-starttls",
    expectation: "post-quantum",
  },
];

const CLASSICAL_ENDPOINTS: readonly PqProbeEndpoint[] = [
  {
    // Every Spilo cluster shares one image and `ssl_groups`, so a single
    // cluster stands for all fourteen.
    id: "spilo-postgresql-artifacts",
    host: "artifacts-postgresql.artifacts.svc",
    port: 5432,
    protocol: "postgres-sslrequest",
    expectation: "classical",
    reason:
      "Spilo's OpenSSL 3.0.2 offers only X25519 and prime256v1 (AI-1265); flip to post-quantum when the image's server selects a hybrid group",
  },
  {
    id: "backblaze-b2",
    host: "s3.us-west-004.backblazeb2.com",
    port: 443,
    protocol: "tls",
    expectation: "classical",
    reason:
      "Backblaze controls the endpoint; backups rely on client-side encryption instead (AI-1264)",
  },
];

/** Every endpoint the probe covers, validated once at load. */
export const PQ_PROBE_ENDPOINTS: readonly PqProbeEndpoint[] = (() => {
  const endpoints = [...POST_QUANTUM_ENDPOINTS, ...CLASSICAL_ENDPOINTS].map(
    (endpoint) => PqProbeEndpointSchema.parse(endpoint),
  );
  const seen = new Set<string>();
  for (const { id } of endpoints) {
    if (seen.has(id)) {
      throw new Error(`Duplicate post-quantum probe endpoint id: ${id}`);
    }
    seen.add(id);
  }
  return endpoints;
})();
