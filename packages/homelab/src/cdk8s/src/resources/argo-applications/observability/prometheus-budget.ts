/**
 * The chart's own API server relabelings (kube-prometheus-stack 93.11.1),
 * repeated because setting the value replaces them, followed by the two
 * histograms no dashboard or rule reads.
 */
export const KUBE_API_SERVER = {
  serviceMonitor: {
    metricRelabelings: [
      {
        action: "drop",
        sourceLabels: ["__name__", "le"],
        regex: String.raw`(etcd_request|apiserver_request_slo|apiserver_request_sli|apiserver_request)_duration_seconds_bucket;(0\.15|0\.2|0\.3|0\.35|0\.4|0\.45|0\.6|0\.7|0\.8|0\.9|1\.25|1\.5|1\.75|2|3|3\.5|4|4\.5|6|7|8|9|15|20|40|45|50)(\.0)?`,
      },
      {
        action: "drop",
        sourceLabels: ["__name__", "le"],
        regex: String.raw`apiserver_watch_events_dispatch_duration_seconds_bucket;(0\.0005|0\.005|0\.025|0\.05|0\.25|0\.5|2\.5)`,
      },
      {
        action: "drop",
        sourceLabels: ["__name__"],
        regex:
          "apiserver_request_body_size_bytes_bucket|apiserver_watch_list_duration_seconds_bucket",
      },
    ],
  },
};

/**
 * The request covers anonymous memory, so Prometheus is not among the first
 * pods evicted. The limit bounds page cache: reading old blocks took the
 * working set to 23 GiB while anonymous memory peaked at 6.3 GiB (7 days to
 * 2026-12-25), and the kubelet counts that cache toward node memory pressure.
 * At the limit the kernel reclaims Prometheus's own cache first.
 */
export const PROMETHEUS_RESOURCES = {
  requests: { cpu: "200m", memory: "3584Mi" },
  limits: { memory: "12Gi" },
};
