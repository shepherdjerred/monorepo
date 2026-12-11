import { describe, expect, test } from "vitest";
import {
  PROD_NODE_INTERNAL_IP,
  PROD_NODE_LAN_IP,
} from "@shepherdjerred/homelab/cdk8s/src/misc/nodes.ts";
import type { FleetNetworkPolicy, FleetPolicyRule } from "./fleet.ts";
import { fleetOf, namespacePeer, policy, tcpPort } from "./fleet-fixtures.ts";
import {
  apiServerRulesOffEndpoint,
  apiServerRulesMissingEndpoint,
  postgresClustersClosedToOperator,
  postgresClustersWithoutApiServer,
} from "./platform-peers.ts";

function apiViolations(rule: FleetPolicyRule) {
  return apiServerRulesOffEndpoint(
    fleetOf({
      networkPolicies: [policy("delivery", "api", { egress: [rule] })],
    }),
  );
}

function to(cidr: string, port: number): FleetPolicyRule {
  return { peers: [{ ipBlock: { cidr } }], ports: [tcpPort(port)] };
}

const CLUSTER = {
  apiVersion: "acid.zalan.do/v1",
  kind: "postgresql",
  metadata: { namespace: "media", name: "media-postgresql" },
};

function clusterPolicy(
  peer: string,
  ports: readonly number[],
): FleetNetworkPolicy {
  return {
    ...policy("media", undefined, {
      ingress: [
        { peers: [namespacePeer(peer)], ports: ports.map((p) => tcpPort(p)) },
      ],
    }),
    podSelector: { matchLabels: { "cluster-name": "media-postgresql" } },
  };
}

function violations(networkPolicies: readonly FleetNetworkPolicy[]) {
  return postgresClustersClosedToOperator(
    fleetOf({ objects: [CLUSTER], networkPolicies }),
  );
}

describe("apiServerRulesOffEndpoint", () => {
  test("both declared control-plane addresses can be advertised", () => {
    expect(apiViolations(to(`${PROD_NODE_INTERNAL_IP}/32`, 6443))).toEqual([]);
    expect(apiViolations(to(`${PROD_NODE_LAN_IP}/32`, 6443))).toEqual([]);
  });

  test("another address is rejected", () => {
    expect(apiViolations(to("192.168.1.82/32", 6443))).toEqual([
      "delivery/api-egress -> 192.168.1.82/32:6443",
    ]);
  });

  test.each([
    ["another port", to("192.168.1.81/32", 443)],
    ["every address", to("0.0.0.0/0", 6443)],
    ["no address", { peers: undefined, ports: [tcpPort(6443)] }],
    ["a namespace", { peers: [namespacePeer("kube")], ports: [tcpPort(6443)] }],
    ["every port", { peers: [{ ipBlock: { cidr: "10.0.0.0/8" } }] }],
  ] as const)("a rule for %s is not an API server rule", (_, rule) => {
    expect(apiViolations({ ports: undefined, ...rule })).toEqual([]);
  });
});

test("specific API grants must include both possible endpoints", () => {
  const one = policy("delivery", "api", {
    egress: [to(`${PROD_NODE_INTERNAL_IP}/32`, 6443)],
  });
  expect(
    apiServerRulesMissingEndpoint(fleetOf({ networkPolicies: [one] })),
  ).toEqual([`delivery/api-egress missing ${PROD_NODE_LAN_IP}/32:6443`]);
  const both = policy("delivery", "api", {
    egress: [
      to(`${PROD_NODE_INTERNAL_IP}/32`, 6443),
      to(`${PROD_NODE_LAN_IP}/32`, 6443),
    ],
  });
  expect(
    apiServerRulesMissingEndpoint(fleetOf({ networkPolicies: [both] })),
  ).toEqual([]);
});

describe("postgresClustersClosedToOperator", () => {
  test("a cluster no Ingress policy selects is open", () => {
    expect(violations([])).toEqual([]);
  });

  test("a policy admitting the operator on SQL and Patroni passes", () => {
    expect(
      violations([clusterPolicy("postgres-operator", [5432, 8008])]),
    ).toEqual([]);
  });

  test("each port closed to the operator is reported", () => {
    expect(violations([clusterPolicy("postgres-operator", [5432])])).toEqual([
      "media/media-postgresql:8008",
    ]);
    expect(violations([clusterPolicy("media", [5432, 8008])])).toEqual([
      "media/media-postgresql:5432",
      "media/media-postgresql:8008",
    ]);
  });

  test("a namespace-wide policy binds the cluster's pods too", () => {
    expect(
      violations([
        policy("media", undefined, {
          ingress: [{ peers: [namespacePeer("tailscale")], ports: undefined }],
        }),
      ]),
    ).toEqual(["media/media-postgresql:5432", "media/media-postgresql:8008"]);
  });
});

function apiServerViolations(networkPolicies: readonly FleetNetworkPolicy[]) {
  return postgresClustersWithoutApiServer(
    fleetOf({ objects: [CLUSTER], networkPolicies }),
  );
}

describe("postgresClustersWithoutApiServer", () => {
  const DNS_ONLY = {
    egress: [{ peers: [namespacePeer("kube-system")], ports: [tcpPort(53)] }],
  };
  const namespaceWide = policy("media", undefined, DNS_ONLY);

  test("a cluster no Egress policy selects reaches the API server", () => {
    expect(apiServerViolations([])).toEqual([]);
  });

  test("a policy that selects the app alone leaves the cluster unpoliced", () => {
    expect(apiServerViolations([policy("media", "media", DNS_ONLY)])).toEqual(
      [],
    );
  });

  test("a namespace-wide policy without the API server cuts Patroni off", () => {
    expect(apiServerViolations([namespaceWide])).toEqual([
      "media/media-postgresql",
    ]);
  });

  test("a policy selecting the operator's spilo label binds the cluster", () => {
    expect(
      apiServerViolations([
        {
          ...namespaceWide,
          podSelector: { matchLabels: { application: "spilo" } },
        },
      ]),
    ).toEqual(["media/media-postgresql"]);
  });

  test.each([
    [
      "both advertised endpoints",
      {
        peers: [
          { ipBlock: { cidr: `${PROD_NODE_INTERNAL_IP}/32` } },
          { ipBlock: { cidr: `${PROD_NODE_LAN_IP}/32` } },
        ],
        ports: [tcpPort(6443)],
      },
    ],
    ["every address", to("0.0.0.0/0", 6443)],
    ["any peer", { peers: undefined, ports: [tcpPort(6443)] }],
  ] as const)("a rule opening %s on 6443 passes", (_, rule) => {
    expect(
      apiServerViolations([
        namespaceWide,
        policy("media", undefined, { egress: [rule] }),
      ]),
    ).toEqual([]);
  });

  test.each([
    ["only the node's LAN address", to(`${PROD_NODE_LAN_IP}/32`, 6443)],
    [
      "only the node's Tailscale address",
      to(`${PROD_NODE_INTERNAL_IP}/32`, 6443),
    ],
    ["another port", to(`${PROD_NODE_INTERNAL_IP}/32`, 443)],
  ] as const)("a rule opening %s does not", (_, rule) => {
    expect(
      apiServerViolations([
        namespaceWide,
        policy("media", undefined, { egress: [rule] }),
      ]),
    ).toEqual(["media/media-postgresql"]);
  });
});
