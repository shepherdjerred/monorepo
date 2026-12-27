import type { Chart } from "cdk8s";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { Namespace } from "cdk8s-plus-31";
import {
  controlPlaneIngressRule,
  dnsEgressRule,
  kubernetesApiEgressRule,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { helmApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";
import type { HelmValuesForChart } from "@shepherdjerred/homelab/cdk8s/src/misc/typed-helm-parameters.ts";
import { catalogPin } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/image-pins.ts";

export function createIntelDevicePluginOperatorNamespace(chart: Chart): void {
  new Namespace(chart, "intel-plugin-namespcae", {
    metadata: {
      name: "intel-device-plugin-operator",
      labels: {
        "pod-security.kubernetes.io/enforce": "privileged",
      },
    },
  });
}

/**
 * Operator controller-manager serves validating/mutating admission webhooks to
 * kube-apiserver on 9443 and reconciles CRs via the Kubernetes API; the GPU
 * device plugin DaemonSet talks only to kubelet over a local unix socket.
 */
export function createIntelDevicePluginNetworkPolicies(chart: Chart): void {
  new KubeNetworkPolicy(chart, "intel-device-plugin-operator-default-netpol", {
    metadata: {
      name: "intel-device-plugin-operator-default-netpol",
      namespace: "intel-device-plugin-operator",
    },
    spec: {
      podSelector: {},
      policyTypes: ["Ingress", "Egress"],
      ingress: [],
      egress: [dnsEgressRule()],
    },
  });

  new KubeNetworkPolicy(chart, "intel-device-plugin-controller-netpol", {
    metadata: {
      name: "intel-device-plugin-controller-netpol",
      namespace: "intel-device-plugin-operator",
    },
    spec: {
      podSelector: {
        matchLabels: { "control-plane": "controller-manager" },
      },
      policyTypes: ["Ingress", "Egress"],
      ingress: [controlPlaneIngressRule([9443])],
      egress: [dnsEgressRule(), kubernetesApiEgressRule()],
    },
  });
}

export function createIntelDevicePluginOperatorApp(chart: Chart) {
  createIntelDevicePluginOperatorNamespace(chart);
  createIntelDevicePluginNetworkPolicies(chart);

  const values: HelmValuesForChart<"intel-device-plugins-operator"> = {
    manager: {
      image: {
        tag: catalogPin("intel/intel-deviceplugin-operator"),
      },
    },
  };

  helmApplication(chart, {
    name: "intel-device-plugin-operator",
    id: "intel-plugins-app",
    namespace: "intel-device-plugin-operator",
    chart: "intel-device-plugins-operator",
    // https://github.com/intel/helm-charts/tree/main/charts/device-plugin-operator
    repoUrl: "https://intel.github.io/helm-charts/",
    targetRevision: versions["intel-device-plugins-operator"],
    valuesObject: values,
    syncPolicy: {
      automated: { enabled: true, selfHeal: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
