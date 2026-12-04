import type { Chart } from "cdk8s";
import { ConfigMap } from "cdk8s-plus-31";

/** The tailnet's MagicDNS domain. Tailscale names each device one label below it. */
export const TAILNET_DNS_ZONE = "tailnet-1a49.ts.net";
/** Tailscale's MagicDNS resolver, served by `ext-tailscale` on torvalds. */
export const MAGICDNS_RESOLVER = "100.100.100.100";

/**
 * Talos renders this server block by default (`CoreDNSConfigMap` in Talos
 * 1.14.6). It is kept byte for byte, including Talos's seven-space indents.
 * It forwards every other name to the host DNS cache through
 * `/etc/resolv.conf`.
 */
const TALOS_DEFAULT_SERVER_BLOCK = `.:53 {
    errors
    health {
        lameduck 5s
    }
    ready
    log . {
        class error
    }
    prometheus :9153

    kubernetes cluster.local in-addr.arpa ip6.arpa {
        pods insecure
        fallthrough in-addr.arpa ip6.arpa
        ttl 30
    }
    forward . /etc/resolv.conf {
       max_concurrent 1000
    }
    cache 30 {
       disable success cluster.local
       disable denial cluster.local
    }
    loop
    reload
    loadbalance
}
`;

/**
 * Tailnet names resolve through MagicDNS only. The torvalds host DNS cache
 * falls back from MagicDNS to the LAN router, which answers NXDOMAIN for every
 * tailnet name. So a slow MagicDNS answer used to turn into a cached "no such
 * host" for real hosts such as `seaweedfs-s3` and `charts`.
 *
 * Pods on torvalds inherit the tailnet search domain, so every lookup also
 * asks for `<name>.tailnet-1a49.ts.net`. Such a search expansion has at least
 * two labels before the zone, and MagicDNS never serves such a name. The
 * template answers those immediately with NXDOMAIN, and every single-label
 * device name falls through to MagicDNS. The negative-caching SOA names only
 * the zone apex and a reserved `.invalid` mailbox, so it invents no tailnet
 * host (see `platform-model/tailnet-names.ts`).
 */
const TAILNET_SERVER_BLOCK = `${TAILNET_DNS_ZONE}:53 {
    errors
    log . {
        class error
    }
    prometheus :9153
    cache 30
    template ANY ANY ${TAILNET_DNS_ZONE} {
        match "^.+[.][^.]+[.]tailnet-1a49[.]ts[.]net[.]$"
        rcode NXDOMAIN
        authority "${TAILNET_DNS_ZONE}. 30 IN SOA ${TAILNET_DNS_ZONE}. hostmaster.invalid. 1 30 30 30 30"
        fallthrough
    }
    forward . ${MAGICDNS_RESOLVER} {
        max_concurrent 1000
    }
}
`;

export const COREDNS_COREFILE =
  TALOS_DEFAULT_SERVER_BLOCK + TAILNET_SERVER_BLOCK;

/**
 * The Corefile of the CoreDNS Deployment that Talos bootstraps. Talos 1.14
 * cannot configure the Corefile (`KubeCoreDNSConfig` has only `enabled` and
 * `image`), so this Application owns the one field. Both writers force their
 * server-side apply. `talosctl upgrade-k8s` resets the Corefile to the Talos
 * default, and self-heal restores this one; CoreDNS's `reload` keeps serving
 * the previous Corefile if a new one fails to load. The object must survive
 * pruning and Application deletion, because CoreDNS cannot start without it.
 */
export function createCoreDnsCorefile(chart: Chart): ConfigMap {
  return new ConfigMap(chart, "coredns-corefile", {
    metadata: {
      name: "coredns",
      namespace: "kube-system",
      annotations: {
        "argocd.argoproj.io/sync-options": "Delete=false,Prune=false",
      },
    },
    data: { Corefile: COREDNS_COREFILE },
  });
}
