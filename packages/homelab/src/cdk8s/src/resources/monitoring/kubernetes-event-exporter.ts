import type { Chart } from "cdk8s";
import {
  KubeClusterRole,
  KubeClusterRoleBinding,
  KubeConfigMap,
  KubeDeployment,
  KubeNetworkPolicy,
  KubeServiceAccount,
  Quantity,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import {
  dnsEgressRule,
  kubernetesApiEgressRule,
  lokiGatewayEgress,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
const EVENT_EXPORTER_IMAGE = `ghcr.io/resmoio/kubernetes-event-exporter:${versions["resmoio/kubernetes-event-exporter"]}`;

const EVENT_EXPORTER_CONFIG = `
logLevel: info
logFormat: json
# 300 (not 60): at 60 the exporter discarded slightly-stale events wholesale — during the
# 2026-07-18 streambot investigation every pod-replacement event aged out before processing,
# leaving pod-kill causes unexplainable from telemetry. 5 min absorbs informer lag/restarts.
maxEventAgeSeconds: 300
# The exporter handles one event at a time, and looking up each event's object
# waits on a client limited to 5 requests per second. It fell more than 5 minutes
# behind and discarded 32,000 to 162,000 events a day (2026-12-11 to 12-25),
# pod evictions among them. The event already names its object.
omitLookup: true
route:
  drop:
    # Drop Normal events - only keep Warning. NOTE: this also drops Normal pod-lifecycle events
    # (Killing/Scheduled/Started), so pod deletions remain invisible here by design.
    # Do not rely on Loki k8s-events alone for pod forensics.
    - type: "Normal"
  routes:
    # Route Warning events to Loki
    - match:
        - receiver: "loki"
receivers:
  - name: "loki"
    loki:
      streamLabels:
        app: kubernetes-events
        namespace: "{{ .InvolvedObject.Namespace }}"
        kind: "{{ .InvolvedObject.Kind }}"
        name: "{{ .InvolvedObject.Name }}"
        reason: "{{ .Reason }}"
        type: "{{ .Type }}"
      url: http://loki-gateway.loki/loki/api/v1/push
`;

// Escapes Go template syntax for JSON-rendered Helm templates (cdk8s outputs JSON).
// Uses backtick-based Go template strings which survive JSON encoding, unlike
// the standard escapeHelmGoTemplate which uses double quotes that get JSON-escaped.
function escapeGoTemplateForJson(template: string): string {
  return template.replaceAll(/\{\{(.*?)\}\}/g, "{{ `{{` }}$1{{ `}}` }}");
}

export function createKubernetesEventExporter(chart: Chart) {
  const namespace = "prometheus";
  const name = "kubernetes-event-exporter";

  // Create ServiceAccount for the event exporter
  new KubeServiceAccount(chart, "event-exporter-sa", {
    metadata: {
      name,
      namespace,
    },
  });

  // The informer lists and watches events; `omitLookup` reads nothing else.
  new KubeClusterRole(chart, "event-exporter-cluster-role", {
    metadata: {
      name,
    },
    rules: [
      {
        apiGroups: [""],
        resources: ["events"],
        verbs: ["get", "watch", "list"],
      },
    ],
  });

  // Bind the ClusterRole to the ServiceAccount
  new KubeClusterRoleBinding(chart, "event-exporter-cluster-role-binding", {
    metadata: {
      name,
    },
    roleRef: {
      apiGroup: "rbac.authorization.k8s.io",
      kind: "ClusterRole",
      name,
    },
    subjects: [
      {
        kind: "ServiceAccount",
        name,
        namespace,
      },
    ],
  });

  const config = escapeGoTemplateForJson(EVENT_EXPORTER_CONFIG);

  // Create ConfigMap with the event exporter configuration
  new KubeConfigMap(chart, "event-exporter-config", {
    metadata: {
      name: `${name}-config`,
      namespace,
    },
    data: {
      "config.yaml": config,
    },
  });

  // Create the Deployment
  new KubeDeployment(chart, "event-exporter", {
    metadata: {
      name,
      namespace,
      labels: {
        app: name,
      },
    },
    spec: {
      replicas: 1,
      selector: {
        matchLabels: {
          app: name,
        },
      },
      template: {
        metadata: {
          labels: {
            app: name,
          },
          // The exporter reads its configuration only at startup.
          annotations: {
            "checksum/config": new Bun.CryptoHasher("sha256")
              .update(config)
              .digest("hex"),
          },
        },
        spec: {
          serviceAccountName: name,
          containers: [
            {
              name: "event-exporter",
              image: EVENT_EXPORTER_IMAGE,
              args: ["-conf=/config/config.yaml"],
              volumeMounts: [
                {
                  name: "config",
                  mountPath: "/config",
                  readOnly: true,
                },
              ],
              resources: {
                // Peak working set hit the 128 MiB limit during the
                // 2026-05-05 home-zwave-js-ui FailedScheduling event storm
                // (4 OOM kills in ~21 minutes; 23 restarts over 13 days).
                // Doubling the limit gives ~2x headroom for typical event
                // surges; the request is the measured p95 working set (64Mi
                // over 7d, 2026-10-31).
                requests: {
                  cpu: Quantity.fromString("50m"),
                  memory: Quantity.fromString("64Mi"),
                },
                limits: {
                  cpu: Quantity.fromString("100m"),
                  memory: Quantity.fromString("256Mi"),
                },
              },
              securityContext: {
                runAsNonRoot: true,
                readOnlyRootFilesystem: true,
                allowPrivilegeEscalation: false,
                runAsUser: 65_534,
                runAsGroup: 65_534,
                seccompProfile: {
                  type: "RuntimeDefault",
                },
              },
            },
          ],
          volumes: [
            {
              name: "config",
              configMap: {
                name: `${name}-config`,
              },
            },
          ],
        },
      },
    },
  });

  new KubeNetworkPolicy(chart, "event-exporter-netpol", {
    metadata: {
      name: `${name}-netpol`,
      namespace,
    },
    spec: {
      podSelector: {
        matchLabels: {
          app: name,
        },
      },
      policyTypes: ["Ingress", "Egress"],
      ingress: [],
      egress: [dnsEgressRule(), kubernetesApiEgressRule(), lokiGatewayEgress()],
    },
  });
}
