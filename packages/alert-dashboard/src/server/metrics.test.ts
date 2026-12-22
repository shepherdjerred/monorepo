import { describe, expect, it } from "vitest";

import { Metrics } from "#server/metrics";

describe("Prometheus metrics", () => {
  it("keeps labelled results separate and supports counted worker batches", () => {
    const metrics = new Metrics();
    metrics.increment("alert_dashboard_webhook_total", { result: "accepted" });
    metrics.increment("alert_dashboard_webhook_total", { result: "error" });
    metrics.increment("alert_dashboard_email_attempt_total", {}, 3);
    metrics.gauge("alert_dashboard_reconciliation_drift", 2);
    metrics.gauge(
      "alert_dashboard_oldest_pending_email_timestamp_seconds",
      1_754_674_400,
    );

    const rendered = metrics.render();
    expect(rendered).toContain(
      'alert_dashboard_webhook_total{result="accepted"} 1',
    );
    expect(rendered).toContain(
      'alert_dashboard_webhook_total{result="error"} 1',
    );
    expect(
      rendered.split("# TYPE alert_dashboard_webhook_total counter").length - 1,
    ).toBe(1);
    expect(rendered).toContain("alert_dashboard_email_attempt_total 3");
    expect(rendered).toContain(
      "# TYPE alert_dashboard_reconciliation_drift gauge",
    );
    expect(rendered).toContain("alert_dashboard_reconciliation_drift 2");
    expect(rendered).toContain(
      "alert_dashboard_oldest_pending_email_timestamp_seconds 1754674400",
    );
  });

  it("renders HTTP request duration histograms with bounded labels for REST deletion gates", () => {
    const metrics = new Metrics();
    metrics.observe("alert_dashboard_http_request_duration_seconds", 0.04, {
      method: "GET",
      route: "/api/v1/ops/snapshot",
      status: "200",
    });
    metrics.increment("alert_dashboard_trpc_requests_total", {
      procedure: "ops.snapshot",
      type: "query",
      result: "ok",
    });

    const rendered = metrics.render();
    expect(rendered).toContain(
      "# TYPE alert_dashboard_http_request_duration_seconds histogram",
    );
    expect(rendered).toContain(
      'alert_dashboard_http_request_duration_seconds_count{method="GET",route="/api/v1/ops/snapshot",status="200"} 1',
    );
    expect(rendered).toContain(
      'alert_dashboard_http_request_duration_seconds_bucket{le="0.05",method="GET",route="/api/v1/ops/snapshot",status="200"} 1',
    );
    expect(rendered).toContain(
      'alert_dashboard_trpc_requests_total{procedure="ops.snapshot",result="ok",type="query"} 1',
    );
  });
});
