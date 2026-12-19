import type { Construct } from "constructs";
import { Chart } from "cdk8s";
import {
  TunnelBinding,
  TunnelBindingTunnelRefKind,
} from "@shepherdjerred/homelab/cdk8s/src/cdk8s-types/cfargotunnel.ts";
import {
  platformModel,
  publicHostnameOfService,
  type PublicHostname,
} from "homelab/src/platform-model.ts";
import type { ProbeModule } from "./probes/blackbox-modules.ts";
import {
  registerBackendProbe,
  registerPublicProbe,
} from "./probes/probe-registry.ts";

// Secret name that the cloudflare-operator expects
// Note: For ClusterTunnel, the secret must be in cloudflare-operator-system namespace
// This is created in cloudflare-operator.ts
export const CLOUDFLARE_TUNNEL_SECRET_NAME = "cloudflare-tunnel-config";

/** Filename projected under /etc/cloudflared/certs for Argo CD origin TLS verification. */
export const ARGOCD_ORIGIN_CA_FILENAME = "argocd-origin-ca.pem";

/**
 * Route a public hostname through the Cloudflare tunnel to a Service.
 *
 * The hostname is not stated here: it is the one `platform-model.json` routes
 * to `serviceName`, and a Service the model does not name fails synthesis.
 */
export function createCloudflareTunnelBinding(
  scope: Construct,
  id: string,
  props: {
    serviceName: string;
    /**
     * The model's route, from `publicHostname(...)`. Needed only for a Service
     * that serves several hostnames; otherwise it is looked up by Service.
     */
    hostname?: PublicHostname;
    /** Explicit metadata.name override to preserve live TunnelBinding identity across chart moves. */
    name?: string;
    namespace?: string;
    annotations?: Record<string, string>;
    disableDnsUpdates?: boolean;
    /**
     * Origin protocol the cloudflared agent uses to reach the in-cluster
     * Service. Defaults to "http" (or "https" if the matched service port is
     * 443). Override to "https" for services that 307-redirect HTTP→HTTPS
     * (e.g. argocd-server in default secure mode).
     */
    protocol?: "http" | "https" | "tcp" | "udp" | "ssh" | "rdp";
    /** Skip TLS verification when `protocol: "https"`. */
    noTlsVerify?: boolean;
    /** Basename of this route's CA bundle under /etc/cloudflared/certs. */
    caPool?: string;
    /** Port the in-cluster Service listens on — used to auto-register a backend health probe. */
    port: number;
    /** Blackbox module override for the backend (in-cluster) probe. Defaults to "http_2xx". */
    probeModule?: ProbeModule;
    /**
     * URL path the backend (in-cluster) HTTP probe requests, e.g. "/ready".
     * Point this at a real health endpoint when the service doesn't return
     * 2xx at "/". Ignored by a `tcp_connect` probeModule. Defaults to "/".
     */
    probePath?: string;
    /** Blackbox module override for the public (Cloudflare-hostname) probe. Defaults to "http_2xx". */
    publicProbeModule?: ProbeModule;
    /**
     * URL path the public HTTP probe requests through Cloudflare, e.g.
     * "/healthz". Use this to point an HTTP probe at a real origin health
     * endpoint so the probe verifies the origin end-to-end rather than only
     * Cloudflare's edge. Ignored by a `tcp_connect` publicProbeModule.
     * Defaults to "/".
     */
    publicProbePath?: string;
    /**
     * Skip auto-registering blackbox probes for this binding. Rare — must
     * carry a comment at the call site explaining why.
     */
    disableProbe?: boolean;
  },
) {
  const route = props.hostname ?? publicHostnameOfService(props.serviceName);
  const routedNamespace = props.namespace ?? Chart.of(scope).namespace;
  if (
    route.service !== props.serviceName ||
    (routedNamespace != null && route.namespace !== routedNamespace)
  ) {
    throw new Error(
      `createCloudflareTunnelBinding(${id}): platform-model.json routes ${route.hostname} to ${route.namespace}/${route.service}, not ${routedNamespace ?? "<no namespace>"}/${props.serviceName}`,
    );
  }
  const fqdn = route.hostname;
  const tunnel = platformModel.cloudflareTunnel;

  const binding = new TunnelBinding(scope, id, {
    metadata: {
      ...(props.name === undefined ? {} : { name: props.name }),
      ...(props.namespace === undefined ? {} : { namespace: props.namespace }),
      ...(props.annotations === undefined
        ? {}
        : { annotations: props.annotations }),
      // Labels and finalizer added by cloudflare-operator controller - include to prevent ArgoCD drift
      labels: {
        "cfargotunnel.com/kind": "TunnelBinding",
        "cfargotunnel.com/name": tunnel.name,
      },
      finalizers: ["cfargotunnel.com/finalizer"],
    },
    subjects: [
      {
        // The operator writes these defaults. Declare them here so ArgoCD's
        // desired state matches the live TunnelBinding under server-side apply.
        kind: "Service",
        name: props.serviceName,
        spec: {
          fqdn,
          http2Origin: false,
          noTlsVerify: props.noTlsVerify ?? false,
          ...(props.caPool === undefined ? {} : { caPool: props.caPool }),
          proxyAddress: "127.0.0.1",
          proxyPort: 0,
          proxyType: "",
          ...(props.protocol === undefined ? {} : { protocol: props.protocol }),
        },
      },
    ],
    tunnelRef: {
      kind: TunnelBindingTunnelRefKind.CLUSTER_TUNNEL,
      name: tunnel.name,
      disableDNSUpdates: props.disableDnsUpdates ?? true,
    },
  });

  if (props.disableProbe !== true) {
    const namespace = props.namespace ?? Chart.of(scope).namespace;
    if (namespace == null) {
      throw new Error(
        `createCloudflareTunnelBinding(${id}): cannot auto-register a blackbox probe without a namespace — pass props.namespace, set one on the chart, or pass disableProbe: true with a comment explaining why.`,
      );
    }
    registerBackendProbe({
      namespace,
      serviceName: props.serviceName,
      port: props.port,
      module: props.probeModule,
      path: props.probePath,
    });
    registerPublicProbe({
      namespace,
      serviceName: props.serviceName,
      fqdn,
      module: props.publicProbeModule,
      path: props.publicProbePath,
    });
  }

  return binding;
}
