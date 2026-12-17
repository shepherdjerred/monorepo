import type { App } from "cdk8s";
import { Chart } from "cdk8s";
import { Namespace } from "cdk8s-plus-31";
import { PostgresqlSpecUsers } from "@shepherdjerred/homelab/cdk8s/generated/imports/acid.zalan.do";
import { closeActivationGate } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/activation.ts";
import { singleAppDatabase } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/postgres-database.ts";
import {
  LLM_GATEWAY_ACTIVE,
  createLlmGatewayDeployment,
} from "@shepherdjerred/homelab/cdk8s/src/resources/llm-gateway/index.ts";

/** Centralized LLM reverse proxy, subscription CONNECT proxy, and admin API. */
export function createLlmGatewayChart(app: App, active = LLM_GATEWAY_ACTIVE) {
  const chart = new Chart(app, "llm-gateway", {
    namespace: "llm-gateway",
    disableResourceNameHashes: true,
  });
  if (!active) return closeActivationGate(chart);
  new Namespace(chart, "llm-gateway-namespace", {
    metadata: { name: "llm-gateway" },
  });
  const database = singleAppDatabase(chart, {
    app: "llm-gateway",
    provision: true,
    userFlags: [PostgresqlSpecUsers.CREATEDB],
  });
  createLlmGatewayDeployment(chart, database);
  return chart;
}
