import type { Chart } from "cdk8s";
import { type Container, EnvValue, Volume } from "cdk8s-plus-31";
import { LLM_PROXY_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import {
  createLlmGatewayCaConfigMap,
  LLM_GATEWAY_CA_FILE,
} from "@shepherdjerred/homelab/cdk8s/src/resources/llm-gateway/public-ca.ts";

/** An agent worker whose provider subscription traffic uses the LLM proxy. */
export type ProviderLlmProxyProps = {
  /**
   * Send provider subscription HTTPS through the LLM gateway's CONNECT proxy,
   * recorded under this caller host. Admits the provider uid to exactly the
   * proxy Service, though its port is otherwise rejected.
   */
  providerLlmProxyCaller?: string;
};

const LLM_GATEWAY_CA_DIRECTORY = "/etc/llm-gateway-ca";

/** In-cluster LLM CONNECT proxy (`llm-proxy.llm-gateway`, HTTP 8080). */
export function llmProxyEgress() {
  return {
    to: [LLM_PROXY_ENDPOINT.peer()],
    ports: [LLM_PROXY_ENDPOINT.tcp()],
  };
}

/**
 * Admit the provider uid to the LLM proxy Service before the port rejections.
 * kube-proxy DNATs the ClusterIP before the filter chain runs, so the rule
 * matches conntrack's original destination: the Service, not whichever gateway
 * pod answers. The rejection of the same port for every other destination
 * (Temporal UI) still applies. Empty when the worker has no proxy route.
 */
export function providerLlmProxyAllowance(
  props: ProviderLlmProxyProps,
  providerUid: number,
): string {
  if (props.providerLlmProxyCaller === undefined) return "";
  const uid = providerUid.toString();
  const port = LLM_PROXY_ENDPOINT.port.toString();
  return `addresses="$(getent ahosts ${LLM_PROXY_ENDPOINT.host} | awk '{print $1}' | sort -u)"
if [ -z "$addresses" ]; then
  echo "unable to resolve ${LLM_PROXY_ENDPOINT.host} for the provider firewall" >&2
  exit 1
fi
for address in $addresses; do
  case "$address" in
    *:*) firewall=ip6tables ;;
    *) firewall=iptables ;;
  esac
  if "$firewall" -C OUTPUT -p tcp -m owner --uid-owner ${uid} -m conntrack --ctorigdst "$address" --ctorigdstport ${port} -j ACCEPT; then
    echo "provider firewall already admits the LLM proxy at $address"
  else
    "$firewall" -I OUTPUT 1 -p tcp -m owner --uid-owner ${uid} -m conntrack --ctorigdst "$address" --ctorigdstport ${port} -j ACCEPT
  fi
done
`;
}

/**
 * Give the worker its proxy route and the public gateway CA, which the
 * provider uid can read. Nothing changes when the worker has no proxy route.
 */
export function routeProviderThroughLlmProxy(
  chart: Chart,
  name: string,
  container: Container,
  props: ProviderLlmProxyProps,
): void {
  const caller = props.providerLlmProxyCaller;
  if (caller === undefined) return;
  container.env.addVariable(
    "AGENT_LLM_PROXY_URL",
    EnvValue.fromValue(
      `http://${caller}@${LLM_PROXY_ENDPOINT.host}:${LLM_PROXY_ENDPOINT.port.toString()}`,
    ),
  );
  container.env.addVariable(
    "AGENT_LLM_PROXY_CA_FILE",
    EnvValue.fromValue(`${LLM_GATEWAY_CA_DIRECTORY}/${LLM_GATEWAY_CA_FILE}`),
  );
  const caVolume = Volume.fromConfigMap(
    chart,
    `${name}-llm-gateway-ca`,
    createLlmGatewayCaConfigMap(chart),
    { name: "llm-gateway-ca", defaultMode: 0o444 },
  );
  container.mount(LLM_GATEWAY_CA_DIRECTORY, caVolume, { readOnly: true });
}
