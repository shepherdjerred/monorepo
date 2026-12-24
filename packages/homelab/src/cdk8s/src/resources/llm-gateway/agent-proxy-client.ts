import type { Chart } from "cdk8s";
import { EnvValue, Volume } from "cdk8s-plus-31";
import { LLM_PROXY_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import {
  createLlmGatewayCaConfigMap,
  LLM_GATEWAY_CA_FILE,
} from "@shepherdjerred/homelab/cdk8s/src/resources/llm-gateway/public-ca.ts";

const LLM_GATEWAY_CA_DIRECTORY = "/etc/llm-gateway-ca";

/**
 * The LLM proxy route for a pod that launches subscription coding CLIs. The
 * application translates these dedicated variables into `HTTPS_PROXY` and the
 * CA variables for the CLI child alone, so the pod's own HTTPS never depends
 * on the proxy. `caller` is the host its traces are recorded under.
 */
export function agentLlmProxyEnv(caller: string) {
  return {
    AGENT_LLM_PROXY_URL: EnvValue.fromValue(
      `http://${caller}@${LLM_PROXY_ENDPOINT.host}:${LLM_PROXY_ENDPOINT.port.toString()}`,
    ),
    AGENT_LLM_PROXY_CA_FILE: EnvValue.fromValue(
      `${LLM_GATEWAY_CA_DIRECTORY}/${LLM_GATEWAY_CA_FILE}`,
    ),
  };
}

/** In-cluster LLM CONNECT proxy (`llm-proxy.llm-gateway`, HTTP 8080). */
export function llmProxyEgress() {
  return {
    to: [LLM_PROXY_ENDPOINT.peer()],
    ports: [LLM_PROXY_ENDPOINT.tcp()],
  };
}

/** Mount for the public gateway CA that `AGENT_LLM_PROXY_CA_FILE` names. */
export function llmGatewayCaMount(chart: Chart, name: string) {
  return {
    path: LLM_GATEWAY_CA_DIRECTORY,
    volume: Volume.fromConfigMap(
      chart,
      `${name}-llm-gateway-ca`,
      createLlmGatewayCaConfigMap(chart),
      { name: "llm-gateway-ca", defaultMode: 0o444 },
    ),
    readOnly: true,
  };
}
