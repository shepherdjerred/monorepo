/** Namespaces whose pods are disposable: CI, sandboxes, betas and rehearsals. */
export const DISPOSABLE_NAMESPACES =
  "woodpecker-ci|renovate-verification|mc-sandbox|.+-beta|.*rehearsal.*";

// Loki alerting rules for Kubernetes events. Only what Prometheus cannot see
// belongs here: its Kube* alerts already cover pods that cannot start, crash
// loops, nodes and volumes.
// Note: Go template syntax escaped for Helm compatibility ({{ "{{" }} ... {{ "}}" }})
export const KUBERNETES_EVENT_ALERT_RULES = `
groups:
  - name: kubernetes-events
    rules:
      # An evicted pod is often deleted before Prometheus scrapes its status, so
      # this reads the kubelet's event. The event's own fields are parsed because
      # the exporter does not fill in templates in Loki stream labels.
      - alert: KubernetesPodEvicted
        expr: |
          sum by (namespace, pod, message) (
            count_over_time({app="kubernetes-events"}
              |= "\\"reason\\":\\"Evicted\\""
              | json
              | involvedObject_kind="Pod"
              | involvedObject_namespace!~"${DISPOSABLE_NAMESPACES}"
              | label_format namespace=involvedObject_namespace, pod=involvedObject_name
            [15m])
          ) > 0
        for: 0m
        labels:
          severity: warning
        annotations:
          summary: "Pod {{ "{{" }} $labels.pod {{ "}}" }} was evicted"
          description: "Kubernetes evicted pod {{ "{{" }} $labels.pod {{ "}}" }} in namespace {{ "{{" }} $labels.namespace {{ "}}" }}. Reason: {{ "{{" }} $labels.message {{ "}}" }} Check that its replacement is running. For a full emptyDir volume, find what filled it; for low node memory, compare the pod's memory use with its request."
`;
