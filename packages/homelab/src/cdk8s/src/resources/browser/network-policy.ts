import type { FirstPartyWebServiceProps } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/web-service.ts";
import {
  BROWSER_ENDPOINT,
  ERRORS_INGEST_ENDPOINT,
  FLAGS_EVALUATION_ENDPOINT,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import {
  blackboxProbeIngressRule,
  dnsEgressRule,
  errorsEgress,
  externalHttpsEgressRule,
  flagsEgress,
  nsPeer,
  prometheusIngressRule,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";

export const BROWSER_FIREWALL_SCRIPT = `set -eu
iptables -F OUTPUT
ip6tables -F OUTPUT
iptables -P OUTPUT DROP
ip6tables -P OUTPUT DROP
iptables -A OUTPUT -o lo -j ACCEPT
ip6tables -A OUTPUT -o lo -j ACCEPT
iptables -A OUTPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
ip6tables -A OUTPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
for address in $(awk '/^nameserver / { print $2 }' /etc/resolv.conf); do
  case "$address" in
    *:*)
      ip6tables -A OUTPUT -d "$address" -p udp --dport 53 -j ACCEPT
      ip6tables -A OUTPUT -d "$address" -p tcp --dport 53 -j ACCEPT
      ;;
    *)
      iptables -A OUTPUT -d "$address" -p udp --dport 53 -j ACCEPT
      iptables -A OUTPUT -d "$address" -p tcp --dport 53 -j ACCEPT
      ;;
  esac
done
# Allow read-only credentialless Flags evaluation port for browser/prod only.
for flags_ip in $(getent ahostsv4 "${FLAGS_EVALUATION_ENDPOINT.host}" | awk '{ print $1 }' | sort -u); do
  iptables -A OUTPUT -d "$flags_ip" -p tcp --dport ${String(FLAGS_EVALUATION_ENDPOINT.port)} -j ACCEPT
done
# Allow the Errors ingest port so the server can report its own failures.
for errors_ip in $(getent ahostsv4 "${ERRORS_INGEST_ENDPOINT.host}" | awk '{ print $1 }' | sort -u); do
  iptables -A OUTPUT -d "$errors_ip" -p tcp --dport ${String(ERRORS_INGEST_ENDPOINT.port)} -j ACCEPT
done
for cidr in 0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.168.0.0/16 224.0.0.0/4; do
  iptables -A OUTPUT -d "$cidr" -j REJECT
done
for cidr in ::/128 ::1/128 fc00::/7 fe80::/10 ff00::/8; do
  ip6tables -A OUTPUT -d "$cidr" -j REJECT
done
iptables -A OUTPUT -p tcp --dport 443 -j ACCEPT
ip6tables -A OUTPUT -p tcp --dport 443 -j ACCEPT
iptables -L OUTPUT -n
ip6tables -L OUTPUT -n`;

export function createBrowserNetworkPolicies(): NonNullable<
  FirstPartyWebServiceProps["policies"]
> {
  return [
    {
      name: "browser-app-netpol",
      selects: "app",
      ingress: [
        prometheusIngressRule([BROWSER_ENDPOINT.port]),
        blackboxProbeIngressRule(BROWSER_ENDPOINT.port),
        {
          from: [
            nsPeer("tailscale"),
            {
              ...nsPeer("alert-dashboard"),
              podSelector: { matchLabels: { app: "alert-dashboard" } },
            },
            {
              ...nsPeer("temporal"),
              podSelector: { matchLabels: { component: "infra-worker" } },
            },
            {
              ...nsPeer("temporal"),
              podSelector: { matchLabels: { component: "promotion-worker" } },
            },
            {
              ...nsPeer("media"),
              podSelector: { matchLabels: { app: "bazarr" } },
            },
            {
              ...nsPeer("media"),
              podSelector: { matchLabels: { app: "streambot" } },
            },
            {
              ...nsPeer("media"),
              podSelector: { matchLabels: { component: "media-network" } },
            },
          ],
          ports: [BROWSER_ENDPOINT.tcp()],
        },
      ],
      egress: [
        dnsEgressRule(),
        flagsEgress(),
        errorsEgress(),
        externalHttpsEgressRule(),
      ],
    },
  ];
}
