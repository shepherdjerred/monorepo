import { Gauge } from "prom-client";
import { register } from "./metrics.ts";

// The post-quantum key-exchange probe sets every gauge for every endpoint in
// one synchronous block, so a scrape never sees a half-updated run. Labels are
// bounded: `probe_endpoint` is an id from `config/pq-probe-endpoints.ts` and `group`
// is a TLS group name.

export const pqProbeExpectedPostQuantum = new Gauge({
  name: "pq_probe_expected_post_quantum",
  help: "1 when the endpoint is expected to negotiate a post-quantum hybrid group, 0 when classical is accepted for now",
  labelNames: ["probe_endpoint"] as const,
  registers: [register],
});

export const pqProbeSuccess = new Gauge({
  name: "pq_probe_success",
  help: "1 when the last probe completed a TLS handshake with the endpoint",
  labelNames: ["probe_endpoint"] as const,
  registers: [register],
});

export const pqProbePostQuantum = new Gauge({
  name: "pq_probe_post_quantum",
  help: "1 when the last probe negotiated a post-quantum hybrid group; 0 for a classical group or a failed probe",
  labelNames: ["probe_endpoint"] as const,
  registers: [register],
});

export const pqProbeNegotiatedGroup = new Gauge({
  name: "pq_probe_negotiated_group_info",
  help: "1 for the key-exchange group the last probe negotiated with the endpoint",
  labelNames: ["probe_endpoint", "group"] as const,
  registers: [register],
});

export const pqProbeLastRunTimestamp = new Gauge({
  name: "pq_probe_last_run_timestamp_seconds",
  help: "Completion time of the last probe of the endpoint",
  labelNames: ["probe_endpoint"] as const,
  registers: [register],
});
