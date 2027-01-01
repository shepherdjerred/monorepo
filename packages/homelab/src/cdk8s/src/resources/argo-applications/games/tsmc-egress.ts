import type { Chart } from "cdk8s";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import {
  dnsEgressRule,
  flagsEgress,
  nsPeer,
  publicAddressPeer,
  tcp,
  udp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import {
  ANALYTICS_INGEST_ENDPOINT,
  ERRORS_INGEST_ENDPOINT,
  STORM_ACCOUNT_INTERNAL_ENDPOINT,
  SUPPORT_ENDPOINT,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import { MOJANG_TEXTURES_CIDR } from "@shepherdjerred/homelab/cdk8s/src/misc/mojang-textures.ts";
import { BRAIN_PORT } from "@shepherdjerred/homelab/cdk8s/src/resources/storm-brain/index.ts";
import { STORM_STATS_INGEST_PORT } from "@shepherdjerred/homelab/cdk8s/src/resources/storm-stats/index.ts";
import { FORUM_MINECRAFT_LINK_PORT } from "@shepherdjerred/homelab/cdk8s/src/resources/storm-forum/minecraft-endpoint.ts";

const NAMESPACE = "minecraft-tsmc";

/**
 * coreprotect.net's A records. CoreProtect calls
 * `http://coreprotect.net/license/` to validate the donation key, plus
 * `update.coreprotect.net` and `stats.coreprotect.net`, all over plain HTTP
 * that it cannot be configured to change. Every one of those names resolves to
 * these two Cloudflare addresses.
 *
 * Cloudflare can move these addresses at any time. To refresh them, run
 * `dig +short A coreprotect.net update.coreprotect.net stats.coreprotect.net`
 * and replace the list. A stale list shows up first as egress denials from
 * `minecraft-tsmc-0` to an `external` address on port 80 in
 * `bun run netpol:check minecraft-tsmc`, about every three hours, when
 * CoreProtect's update check runs. CoreProtect's own symptoms are "An error
 * occurred while checking for updates." in the server log and, once the
 * license it caches in `plugins/CoreProtect/.license` needs revalidating, an
 * "Invalid donation key." and a `co status` that no longer reports
 * "License: Valid donation key.".
 */
export const COREPROTECT_ADDRESSES = [
  "104.21.72.32/32",
  "172.67.174.103/32",
] as const;

/**
 * Where The Storm's game server connects, sized from 63 hours of the
 * enforcer's log for `minecraft-tsmc-0` (2026-11-25 to 2026-11-28, across
 * four pod addresses) and from the image's plugin configuration.
 *
 * - Cluster DNS.
 * - Flags evaluation (`FLAGS_URL`), for gameplay and rollout flags.
 * - First-party analytics ingest (`ANALYTICS_INGEST_URL`), for game session and activity events.
 * - First-party Errors ingest, for The Storm's asynchronous error reporting.
 * - storm-stats ingest (`STORM_STATS_INGEST_URL`), for the stats outbox.
 * - storm-brain (`brainUrl` in the safety and agent configs).
 * - Private Storm Forum account linking, Storm Account settings, and Support.
 * - TCP 443 to public addresses: Mojang session and profile services, Xbox
 *   and Geyser for Bedrock players, Discord, and plugin update checks. These
 *   addresses cannot be listed ahead of time.
 * - TCP 80 to CoreProtect's and Mojang's texture addresses only.
 * - UDP 3478 and 19302 to public addresses: Geyser's NetherNet STUN
 *   discovery (`stun.cloudflare.com`, `stun.l.google.com`). The owned Geyser
 *   config sets advertise-addresses and turns stun-discovery off, so this
 *   path is idle unless that list is cleared.
 *
 * Inbound traffic is governed by `createMinecraftProxyTrust` and
 * `createMinecraftPublicStatus`. Replies to it are not new connections, so
 * this policy does not need to open them.
 */
export function createMinecraftTsmcEgress(chart: Chart): void {
  new KubeNetworkPolicy(chart, `${NAMESPACE}-egress`, {
    metadata: { name: `${NAMESPACE}-egress`, namespace: NAMESPACE },
    spec: {
      podSelector: {},
      policyTypes: ["Egress"],
      egress: [
        dnsEgressRule(),
        flagsEgress(),
        {
          to: [ANALYTICS_INGEST_ENDPOINT.peer()],
          ports: [ANALYTICS_INGEST_ENDPOINT.tcp()],
        },
        {
          to: [ERRORS_INGEST_ENDPOINT.peer()],
          ports: [ERRORS_INGEST_ENDPOINT.tcp()],
        },
        {
          to: [nsPeer("storm-stats")],
          ports: [tcp(STORM_STATS_INGEST_PORT)],
        },
        { to: [nsPeer("storm-brain")], ports: [tcp(BRAIN_PORT)] },
        { to: [publicAddressPeer()], ports: [tcp(443)] },
        {
          to: [
            ...COREPROTECT_ADDRESSES.map((cidr) => ({ ipBlock: { cidr } })),
            { ipBlock: { cidr: MOJANG_TEXTURES_CIDR } },
          ],
          ports: [tcp(80)],
        },
        { to: [publicAddressPeer()], ports: [udp(3478), udp(19_302)] },
      ],
    },
  });
  // Private product services admit these requests only from Paper.
  const paperAccounts = `${NAMESPACE}-forum-link-egress`;
  new KubeNetworkPolicy(chart, paperAccounts, {
    metadata: { name: paperAccounts, namespace: NAMESPACE },
    spec: {
      podSelector: {
        matchLabels: {
          "app.kubernetes.io/instance": "minecraft-tsmc",
          "app.kubernetes.io/name": "minecraft",
        },
      },
      policyTypes: ["Egress"],
      egress: [
        {
          to: [
            {
              ...nsPeer("storm-forum"),
              podSelector: {
                matchLabels: { app: "storm-forum", component: "web" },
              },
            },
          ],
          ports: [tcp(FORUM_MINECRAFT_LINK_PORT)],
        },
        {
          to: [STORM_ACCOUNT_INTERNAL_ENDPOINT.peer()],
          ports: [STORM_ACCOUNT_INTERNAL_ENDPOINT.tcp()],
        },
        {
          to: [SUPPORT_ENDPOINT.peer()],
          ports: [SUPPORT_ENDPOINT.tcp()],
        },
      ],
    },
  });
}
