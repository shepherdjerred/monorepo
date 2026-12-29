import type { Chart } from "cdk8s";
import { Size } from "cdk8s";
import { Cpu, EnvValue } from "cdk8s-plus-31";
import type {
  NetworkPolicyEgressRule,
  NetworkPolicyPeer,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { restrictedContainer } from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import { ERRORS_INGEST_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import {
  prismaMigrateInitContainer,
  singleAppDatabase,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/postgres-database.ts";
import { bunServerEnv } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import { FirstPartyWebService } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/web-service.ts";
import {
  blackboxProbeIngressRule,
  dnsEgressRule,
  nsPeer,
  prometheusIngressRule,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { firstPartyImageRecipe } from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import type { TailnetService } from "homelab/src/platform-model.ts";

export type PreparedPrismaWebServiceConfig = {
  readonly app: "finance" | "mailbox";
  readonly endpoint: { readonly port: number };
  readonly bugsinkDsn: string;
  readonly tailscaleHost?: TailnetService;
  readonly extraEnv: Readonly<Record<string, EnvValue>>;
  readonly extraEgress: readonly NetworkPolicyEgressRule[];
  readonly extraIngressPeers?: readonly NetworkPolicyPeer[];
};

/**
 * Shared deployment factory for prepared first-party Bun + Prisma web services
 * that expose a Tailscale ingress and standard observability/database wiring.
 */
export function createPreparedPrismaWebService(
  chart: Chart,
  config: PreparedPrismaWebServiceConfig,
) {
  const {
    app,
    endpoint,
    bugsinkDsn,
    tailscaleHost,
    extraEnv,
    extraEgress,
    extraIngressPeers = [],
  } = config;
  const database = singleAppDatabase(chart, {
    app,
    provision: true,
    userFlags: [],
  });
  const service = new FirstPartyWebService(chart, `${app}-web-service`, {
    name: app,
    port: endpoint.port,
    probes: {
      live: "/healthz",
      ready: "/readyz",
      startup: { failureThreshold: 18 },
    },
    deployment: {
      automountServiceAccountToken: false,
      dns: { options: [{ name: "ndots", value: "2" }] },
    },
    containers: () => {
      const image = firstPartyImageRecipe(app);
      const securityContext = restrictedContainer(1000);
      return {
        init: [
          prismaMigrateInitContainer({
            image,
            securityContext,
            dbEnv: database.env,
            command: [`/usr/local/bin/${app}`, "--migrate"],
          }),
        ],
        server: {
          image,
          securityContext,
          resources: {
            cpu: { request: Cpu.millis(50), limit: Cpu.millis(500) },
            memory: {
              request: Size.mebibytes(128),
              limit: Size.mebibytes(512),
            },
          },
          envVariables: {
            ...database.env,
            ...bunServerEnv(endpoint.port),
            ENVIRONMENT: EnvValue.fromValue("production"),
            ...extraEnv,
            ERRORS_DSN: EnvValue.fromValue(bugsinkDsn),
            BUGSINK_DSN: EnvValue.fromValue(bugsinkDsn),
          },
        },
      };
    },
    serviceName: app,
    tailscale: {
      probePath: "/readyz",
      hosts: [
        {
          id: `${app}-ingress`,
          // Prepared service: activation declares the host in
          // platform-model.json and passes tailnetService(app).
          host: tailscaleHost ?? {
            host: app,
            namespace: app,
            exposure: "ingress",
          },
        },
      ],
    },
    policies: [
      {
        name: `${app}-app-netpol`,
        selects: "app",
        ingress: [
          prometheusIngressRule([endpoint.port]),
          blackboxProbeIngressRule(endpoint.port),
          {
            from: [nsPeer("tailscale"), ...extraIngressPeers],
            ports: [tcp(endpoint.port)],
          },
        ],
        egress: [
          dnsEgressRule(),
          database.egress,
          ...extraEgress,
          {
            to: [ERRORS_INGEST_ENDPOINT.peer()],
            ports: [ERRORS_INGEST_ENDPOINT.tcp()],
          },
        ],
      },
    ],
  });
  database.createClusterIngressPolicy(
    `${app}-postgresql-netpol`,
    { app },
    { name: `${app}-postgresql-netpol` },
  );
  return service;
}
