import { describe, expect, test } from "vitest";
import { z } from "zod";
import { replaceGrafanaVariables } from "@shepherdjerred/homelab/cdk8s/scripts/grafana-variable-substitution.ts";
import {
  createAiProviderDashboard,
  exportAiProviderDashboardJson,
} from "./ai-provider-dashboard.ts";

const GATEWAY_METRICS_RS = new URL(
  "../../../../../llm-gateway/src/metrics.rs",
  import.meta.url,
);

const PanelSchema = z
  .object({
    title: z.string().optional(),
    type: z.string().optional(),
    targets: z
      .array(z.object({ expr: z.string().optional() }).loose())
      .optional(),
  })
  .loose();

const DashboardSchema = z
  .object({
    uid: z.string(),
    title: z.string(),
    panels: z.array(PanelSchema),
  })
  .loose();

describe("AI Provider Health Grafana dashboard", () => {
  test("preserves existing provider and LLM panels alongside the LLM Gateway row", () => {
    const exported = exportAiProviderDashboardJson()
      .replaceAll('{{ print "{{" }}', "{{")
      .replaceAll('{{ print "}}" }}', "}}");
    const parsed = DashboardSchema.parse(JSON.parse(exported));

    expect(parsed.uid).toBe("ai-provider-health");
    const titles = parsed.panels.map((panel) => panel.title ?? "");

    expect(titles).toContain("Overview");
    expect(titles).toContain("LLM Runtime");
    expect(titles).toContain("Provider-Billed Spend");
    expect(titles).toContain("LLM Gateway");
    expect(titles).toContain("Gateway Request Rate");
    expect(titles).toContain("Gateway 5xx Error Ratio");
    expect(titles).toContain("Gateway Request Latency (p50 & p95)");
    expect(titles).toContain("Gateway Token Throughput");
    expect(titles).toContain("Gateway Cost Burn (24h)");
    expect(titles).toContain("Gateway Policy Rejections (15m)");
    expect(titles).toContain("Gateway Subscription Quota Utilization");
    expect(titles).toContain("Gateway Subscription Quota Time Until Reset");
    expect(titles).toContain("Gateway Antigravity Quota Responses (15m)");
    expect(titles).toContain("Gateway Budget Utilization");
  });

  test("queries every metric emitted by packages/llm-gateway/src/metrics.rs and no unemitted names", async () => {
    const metricsSource = await Bun.file(GATEWAY_METRICS_RS).text();
    const emittedBases = Array.from(
      metricsSource.matchAll(/registry\.register\(\s*"([^"]+)"/gu),
      (match) => match[1] ?? "",
    );
    expect(emittedBases).toHaveLength(15);

    const built = DashboardSchema.parse(createAiProviderDashboard());
    const allExprs = built.panels.flatMap((panel) =>
      (panel.targets ?? []).flatMap((target) =>
        target.expr === undefined ? [] : [target.expr],
      ),
    );
    const gatewayMetricsInDashboard = new Set(
      allExprs.flatMap((expr) =>
        Array.from(
          replaceGrafanaVariables(expr).matchAll(/\b(gateway_[a-z0-9_]+)\b/gu),
          (match) => match[1] ?? "",
        ),
      ),
    );

    const dashboardBases = new Set(
      Array.from(gatewayMetricsInDashboard, (name) =>
        name.replace(/(?:_total|_bucket|_sum|_count)$/u, ""),
      ),
    );
    for (const base of emittedBases) {
      expect(dashboardBases).toContain(base);
    }
    for (const base of dashboardBases) {
      expect(emittedBases).toContain(base);
    }

    const joined = allExprs.join("\n");
    expect(joined).not.toContain("llm_gateway_");
    expect(joined).not.toContain("ai_usage_");
    expect(joined).not.toContain("ai_subscription_");
    expect(joined).not.toContain("llm_external_");
  });
});
