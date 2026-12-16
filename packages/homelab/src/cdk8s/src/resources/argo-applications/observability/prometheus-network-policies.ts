import type { Chart } from "cdk8s";
import {
  IntOrString,
  KubeNetworkPolicy,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { MAIL_SMTP_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import {
  alertmanagerPeer,
  blackboxExporterPeer,
  blackboxProbeIngressRule,
  controlPlaneIngressRule,
  dnsEgressRule,
  grafanaImageRendererPeer,
  grafanaPeer,
  homeAssistantEgressRule,
  kubernetesApiEgressRule,
  lokiGatewayEgress,
  lokiSingleBinaryPeer,
  nsPeer,
  postgresEgress,
  prometheusAdapterPeer,
  prometheusHostScrapeEgressRules,
  prometheusIngressRule,
  prometheusServerPeer,
  publicAddressPeer,
  pyroscopePeer,
  scryptedEgressRule,
  tailscaleIngressRule,
  tcp,
  tempoPeer,
  udp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import {
  ALERTMANAGER_GATEWAY_PORT,
  PROMETHEUS_GATEWAY_PORT,
} from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/observability/monitoring-auth-gateways.ts";

const GRAFANA_NAMED_PORT = {
  port: IntOrString.fromString("grafana"),
  protocol: "TCP",
};

/**
 * Companion NetworkPolicies for the upstream Helm workloads in `prometheus`
 * (`prometheus`, `alertmanager`, `grafana`, `grafana-image-renderer`,
 * `prometheus-operator`, `kube-state-metrics`, `prometheus-adapter`, and
 * `blackbox-exporter`).
 *
 * Uses per-component podSelectors (no empty `podSelector: {}`) so the
 * repo-synthesized pods in `prometheus` (`kubernetes-event-exporter` and the
 * four host collectors) keep their tighter standalone boundaries.
 */
export function createPrometheusNetworkPolicies(chart: Chart): void {
  // Prometheus server: serves authenticated gateway on 9091 (Service 9090) and
  // config-reloader on 8080; scrapes cluster pods via Service/PodMonitors and
  // host-network node targets (`torvalds` and `liskov`).
  new KubeNetworkPolicy(chart, "prometheus-server-netpol", {
    metadata: { name: "prometheus-server-netpol", namespace: "prometheus" },
    spec: {
      podSelector: {
        matchLabels: {
          "app.kubernetes.io/name": "prometheus",
          "app.kubernetes.io/instance": "prometheus-kube-prometheus-prometheus",
        },
      },
      policyTypes: ["Ingress", "Egress"],
      ingress: [
        tailscaleIngressRule([PROMETHEUS_GATEWAY_PORT]),
        blackboxProbeIngressRule(PROMETHEUS_GATEWAY_PORT),
        {
          from: [
            prometheusServerPeer(),
            grafanaPeer(),
            prometheusAdapterPeer(),
            nsPeer("alert-dashboard"),
            nsPeer("tempo"),
            nsPeer("alloy-gateway"),
            nsPeer("delivery-worker-jobs"),
            {
              ...nsPeer("temporal"),
              podSelector: {
                matchExpressions: [
                  {
                    key: "component",
                    operator: "In",
                    values: ["agent-worker", "infra-worker", "delivery-worker"],
                  },
                ],
              },
            },
          ],
          ports: [tcp(PROMETHEUS_GATEWAY_PORT)],
        },
        // Config-reloader metrics self-scrape.
        {
          from: [prometheusServerPeer()],
          ports: [tcp(8080)],
        },
      ],
      egress: [
        dnsEgressRule(),
        kubernetesApiEgressRule(),
        // Cluster pod metrics scraping + Alertmanager alert delivery; each
        // target workload's own Ingress policy restricts the exact metrics port.
        { to: [{ namespaceSelector: {} }] },
        ...prometheusHostScrapeEgressRules(),
      ],
    },
  });

  // Alertmanager: serves authenticated gateway on 9094 (Service 9093) and
  // delivers alert webhooks to Hub (`alert-dashboard:7341`) and fallback email
  // to Mail (`mail:25`).
  new KubeNetworkPolicy(chart, "alertmanager-netpol", {
    metadata: { name: "alertmanager-netpol", namespace: "prometheus" },
    spec: {
      podSelector: {
        matchLabels: {
          "app.kubernetes.io/name": "alertmanager",
          "app.kubernetes.io/instance":
            "prometheus-kube-prometheus-alertmanager",
        },
      },
      policyTypes: ["Ingress", "Egress"],
      ingress: [
        tailscaleIngressRule([ALERTMANAGER_GATEWAY_PORT]),
        blackboxProbeIngressRule(ALERTMANAGER_GATEWAY_PORT),
        {
          from: [
            prometheusServerPeer(),
            grafanaPeer(),
            alertmanagerPeer(),
            nsPeer("alert-dashboard"),
            lokiSingleBinaryPeer(),
            {
              ...nsPeer("temporal"),
              podSelector: {
                matchExpressions: [
                  {
                    key: "component",
                    operator: "In",
                    values: [
                      "gateway",
                      "reports-worker",
                      "repo-worker",
                      "infra-worker",
                    ],
                  },
                ],
              },
            },
          ],
          ports: [tcp(ALERTMANAGER_GATEWAY_PORT)],
        },
        {
          from: [alertmanagerPeer()],
          ports: [udp(ALERTMANAGER_GATEWAY_PORT)],
        },
        {
          from: [prometheusServerPeer()],
          ports: [tcp(8080)],
        },
      ],
      egress: [
        dnsEgressRule(),
        {
          to: [alertmanagerPeer()],
          ports: [
            tcp(ALERTMANAGER_GATEWAY_PORT),
            udp(ALERTMANAGER_GATEWAY_PORT),
          ],
        },
        {
          to: [nsPeer("alert-dashboard")],
          ports: [tcp(7341)],
        },
        {
          to: [MAIL_SMTP_ENDPOINT.peer()],
          ports: [MAIL_SMTP_ENDPOINT.tcp()],
        },
      ],
    },
  });

  // Grafana: serves HTTP on 3000 (`grafana`), watches dashboard ConfigMaps via
  // the Kubernetes API, connects to `grafana-postgresql:5432`,
  // `grafana-image-renderer:8081`, Prometheus, Alertmanager, Loki, Tempo, and
  // Pyroscope.
  new KubeNetworkPolicy(chart, "grafana-netpol", {
    metadata: { name: "grafana-netpol", namespace: "prometheus" },
    spec: {
      podSelector: {
        matchLabels: {
          "app.kubernetes.io/name": "grafana",
          "app.kubernetes.io/instance": "prometheus",
        },
      },
      policyTypes: ["Ingress", "Egress"],
      ingress: [
        tailscaleIngressRule([3000]),
        blackboxProbeIngressRule(3000),
        {
          from: [prometheusServerPeer(), grafanaImageRendererPeer()],
          ports: [tcp(3000)],
        },
        // Hub and Temporal infra-worker address Grafana by its named port.
        {
          from: [
            nsPeer("alert-dashboard"),
            {
              ...nsPeer("temporal"),
              podSelector: { matchLabels: { component: "infra-worker" } },
            },
          ],
          ports: [GRAFANA_NAMED_PORT],
        },
      ],
      egress: [
        dnsEgressRule(),
        kubernetesApiEgressRule(),
        postgresEgress("grafana-postgresql"),
        {
          to: [prometheusServerPeer()],
          ports: [tcp(PROMETHEUS_GATEWAY_PORT)],
        },
        {
          to: [alertmanagerPeer()],
          ports: [tcp(ALERTMANAGER_GATEWAY_PORT)],
        },
        {
          to: [grafanaImageRendererPeer()],
          ports: [tcp(8081)],
        },
        lokiGatewayEgress(),
        { to: [tempoPeer()], ports: [tcp(3200)] },
        { to: [pyroscopePeer()], ports: [tcp(4040)] },
        { to: [publicAddressPeer()], ports: [tcp(443)] },
      ],
    },
  });

  // Grafana Image Renderer: accepts render requests from Grafana on 8081 and
  // calls back into Grafana on 3000.
  new KubeNetworkPolicy(chart, "grafana-image-renderer-netpol", {
    metadata: {
      name: "grafana-image-renderer-netpol",
      namespace: "prometheus",
    },
    spec: {
      podSelector: {
        matchLabels: {
          "app.kubernetes.io/name": "grafana-image-renderer",
          "app.kubernetes.io/instance": "prometheus",
        },
      },
      policyTypes: ["Ingress", "Egress"],
      ingress: [{ from: [grafanaPeer()], ports: [tcp(8081)] }],
      egress: [dnsEgressRule(), { to: [grafanaPeer()], ports: [tcp(3000)] }],
    },
  });

  // Prometheus Operator: serves admission webhooks to kube-apiserver and
  // metrics to Prometheus on 10250; reconciles monitoring CRs via K8s API.
  new KubeNetworkPolicy(chart, "prometheus-operator-netpol", {
    metadata: { name: "prometheus-operator-netpol", namespace: "prometheus" },
    spec: {
      podSelector: {
        matchLabels: {
          "app.kubernetes.io/component": "prometheus-operator",
          "app.kubernetes.io/instance": "prometheus",
        },
      },
      policyTypes: ["Ingress", "Egress"],
      ingress: [
        controlPlaneIngressRule([10_250]),
        prometheusIngressRule([10_250]),
      ],
      egress: [dnsEgressRule(), kubernetesApiEgressRule()],
    },
  });

  // kube-state-metrics: reads cluster object state from K8s API and serves
  // metrics to Prometheus on 8080/8081.
  new KubeNetworkPolicy(chart, "kube-state-metrics-netpol", {
    metadata: { name: "kube-state-metrics-netpol", namespace: "prometheus" },
    spec: {
      podSelector: {
        matchLabels: {
          "app.kubernetes.io/name": "kube-state-metrics",
          "app.kubernetes.io/instance": "prometheus",
        },
      },
      policyTypes: ["Ingress", "Egress"],
      ingress: [prometheusIngressRule([8080, 8081])],
      egress: [dnsEgressRule(), kubernetesApiEgressRule()],
    },
  });

  // prometheus-adapter: serves `v1beta1.metrics.k8s.io` APIService to
  // kube-apiserver on 6443 and queries Prometheus on 9091.
  new KubeNetworkPolicy(chart, "prometheus-adapter-netpol", {
    metadata: { name: "prometheus-adapter-netpol", namespace: "prometheus" },
    spec: {
      podSelector: {
        matchLabels: {
          "app.kubernetes.io/name": "prometheus-adapter",
          "app.kubernetes.io/instance": "prometheus-adapter",
        },
      },
      policyTypes: ["Ingress", "Egress"],
      ingress: [controlPlaneIngressRule([6443]), prometheusIngressRule([6443])],
      egress: [
        dnsEgressRule(),
        kubernetesApiEgressRule(),
        {
          to: [prometheusServerPeer()],
          ports: [tcp(PROMETHEUS_GATEWAY_PORT)],
        },
      ],
    },
  });

  // blackbox-exporter: accepts probe requests from Prometheus on 9115 and
  // probes registered in-cluster backend Services (including hostNetwork
  // workloads on torvalds) plus public external sites.
  new KubeNetworkPolicy(chart, "blackbox-exporter-netpol", {
    metadata: { name: "blackbox-exporter-netpol", namespace: "prometheus" },
    spec: {
      podSelector: blackboxExporterPeer().podSelector,
      policyTypes: ["Ingress", "Egress"],
      ingress: [prometheusIngressRule([9115])],
      egress: [
        dnsEgressRule(),
        { to: [{ namespaceSelector: {} }] },
        homeAssistantEgressRule(),
        scryptedEgressRule(),
        { to: [publicAddressPeer()], ports: [tcp(443), tcp(80)] },
      ],
    },
  });
}
