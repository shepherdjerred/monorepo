import type { Chart } from "cdk8s";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { Namespace } from "cdk8s-plus-31";
import type { HelmValuesForChart } from "@shepherdjerred/homelab/cdk8s/src/misc/typed-helm-parameters.ts";
import { CI_NODE_TOLERATION } from "@shepherdjerred/homelab/cdk8s/src/misc/nodes.ts";
import {
  dnsEgressRule,
  kubernetesApiEgressRule,
  lokiGatewayEgress,
  prometheusIngressRule,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { helmApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";
import {
  catalogPin,
  chartRevision,
} from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/image-pins.ts";

export function createPromtailNamespace(chart: Chart): void {
  new Namespace(chart, "promtail-namespcae", {
    metadata: {
      name: "promtail",
      labels: {
        "pod-security.kubernetes.io/enforce": "privileged",
      },
    },
  });
}

/**
 * Promtail discovers local pods via the Kubernetes API, pushes logs to
 * `loki-gateway.loki` (pod port 8080), and exposes metrics to Prometheus on
 * 3101 via PodMonitor.
 */
export function createPromtailNetworkPolicy(chart: Chart): void {
  new KubeNetworkPolicy(chart, "promtail-netpol", {
    metadata: {
      name: "promtail-netpol",
      namespace: "promtail",
    },
    spec: {
      podSelector: {},
      policyTypes: ["Ingress", "Egress"],
      ingress: [prometheusIngressRule([3101])],
      egress: [dnsEgressRule(), kubernetesApiEgressRule(), lokiGatewayEgress()],
    },
  });
}

/**
 * RE2 pattern retaining every `kube-network-policies` log line queried by
 * `network-policy-enforcement-dashboard.ts` and `scripts/network-policy/namespace-denials.ts`
 * (denials, paired `Evaluating packet` headers with `id`/`srcPod`/`dstPod`,
 * policy-limit notices, and klog Warning/Error lines). Raw packet hex dumps
 * (~36% of bytes) and allowed-packet/sync chatter (~41% of bytes) do not match
 * and are dropped before Loki ingestion.
 */
export const KUBE_NETWORK_POLICIES_KEEP_PATTERN =
  "Packet denied by|Evaluating packet|Pod has limited all|^[EW][0-9]{4} ";

export const KUBE_NETWORK_POLICIES_DROP_REASON = "kube_network_policies_noise";

export function createPromtailApp(chart: Chart) {
  createPromtailNamespace(chart);
  createPromtailNetworkPolicy(chart);

  const promtailValues: HelmValuesForChart<"promtail"> = {
    image: {
      tag: catalogPin("grafana/promtail"),
    },
    config: {
      clients: [
        {
          url: "http://loki-gateway.loki/loki/api/v1/push",
        },
      ],
    },
    // Baseline request (no limits) so log shipping isn't BestEffort.
    // 30d peak ~315m / ~350Mi; request reflects steady state.
    resources: {
      requests: {
        cpu: "100m",
        memory: "256Mi",
      },
    },
    // Promtail is the only Loki log shipper; without this, CI pod logs on the
    // tainted liskov node are never collected (and KubeDaemonSetMisScheduled
    // fires for the pre-taint pod stranded there).
    tolerations: [CI_NODE_TOLERATION],
  };

  // The generated Promtail Helm values type only models the default `{ cri: {} }`
  // stage under `config.snippets.pipelineStages`, so spread the typed values
  // into `uncheckedValuesObject` to append the `match`/`drop` stage.
  const uncheckedValuesObject: Record<string, unknown> = {
    ...promtailValues,
    config: {
      ...promtailValues.config,
      snippets: {
        pipelineStages: [
          { cri: {} },
          {
            match: {
              selector: `{namespace="kube-system", container="kube-network-policies"} !~ "${KUBE_NETWORK_POLICIES_KEEP_PATTERN}"`,
              action: "drop",
              drop_counter_reason: KUBE_NETWORK_POLICIES_DROP_REASON,
            },
          },
        ],
      },
    },
  };

  return helmApplication(chart, {
    name: "promtail",
    namespace: "promtail",
    chart: "promtail",
    // https://github.com/grafana/helm-charts/tree/main/charts/promtail
    repoUrl: "ghcr.io/grafana/helm-charts",
    targetRevision: chartRevision("promtail"),
    uncheckedValuesObject,
    syncPolicy: {
      automated: { enabled: true, selfHeal: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
