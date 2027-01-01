import { App, Chart, Testing } from "cdk8s";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { VIRTUAL_KEYS_DESIRED_STATE } from "@shepherdjerred/llm-policy";
import {
  GATEWAY_WORKLOADS,
  GATEWAY_WORKLOADS_VARIABLE,
  gatewayKeyVariables,
} from "@shepherdjerred/llm-policy/workloads";
import { llmWorkloadKeyEnvVars } from "@shepherdjerred/homelab/cdk8s/src/misc/llm-provider-credentials.ts";
import { setupCharts } from "@shepherdjerred/homelab/cdk8s/src/setup-charts.ts";

const EnvVar = z.object({
  name: z.string(),
  value: z.string().optional(),
  valueFrom: z
    .object({
      secretKeyRef: z.object({ name: z.string(), key: z.string() }).optional(),
    })
    .optional(),
});

function newChart(): Chart {
  return new Chart(new App(), "workers", { namespace: "temporal" });
}

/** Every environment variable in a manifest, whatever kind of object holds it. */
function environmentOf(node: unknown): z.infer<typeof EnvVar>[] {
  if (Array.isArray(node)) return node.flatMap((item) => environmentOf(item));
  if (typeof node !== "object" || node === null) return [];
  return Object.entries(node).flatMap(([key, value]) => {
    const list =
      key === "env" ? z.array(EnvVar).safeParse(value).data : undefined;
    return list ?? environmentOf(value);
  });
}

const SINGLE_KEY = [
  "temporal-scout-data-dragon",
  "temporal-scout-queue-windows",
  "temporal-scout-season-refresh",
  "temporal-scout-tips-batch",
  "temporal-deps-summary",
  "temporal-vuln-link-remediation",
] as const;

describe("llmWorkloadKeyEnvVars", () => {
  test("adds nothing when no workload has moved", () => {
    const chart = newChart();
    expect(llmWorkloadKeyEnvVars(chart, [])).toEqual({});
    expect(Testing.synth(chart)).toEqual([]);
  });

  test("lists the workloads and reads each key from its own item", () => {
    const chart = newChart();
    const variables = llmWorkloadKeyEnvVars(chart, [
      "temporal-agent-task",
      "temporal-homelab-audit",
    ]);
    expect(variables["LLM_GATEWAY_WORKLOADS"]?.value).toBe(
      "temporal-agent-task,temporal-homelab-audit",
    );
    expect(
      variables["LLM_GATEWAY_API_KEY_TEMPORAL_AGENT_TASK"]?.valueFrom
        ?.secretKeyRef,
    ).toEqual({
      name: "temporal-agent-task-llm-gateway",
      key: "LLM_GATEWAY_API_KEY",
    });
    expect(Testing.synth(chart)).toHaveLength(2);
  });

  test("writes exactly what a process accepts at startup", () => {
    const workloads = VIRTUAL_KEYS_DESIRED_STATE.keys.flatMap((key) =>
      key.cutoverBlocker === undefined
        ? GATEWAY_WORKLOADS.filter(
            (name) =>
              name === key.name &&
              !SINGLE_KEY.some((single) => single === name),
          )
        : [],
    );
    const variables = llmWorkloadKeyEnvVars(newChart(), workloads);
    const names = Object.keys(variables);
    // The check that llm-runtime makes when a process starts.
    const accepted = gatewayKeyVariables(
      variables[GATEWAY_WORKLOADS_VARIABLE]?.value,
      names,
    );
    expect(workloads).not.toEqual([]);
    expect([...accepted.keys()]).toEqual(workloads);
    expect(names.toSorted()).toEqual(
      [GATEWAY_WORKLOADS_VARIABLE, ...accepted.values()].toSorted(),
    );
  });

  test("refuses a workload that llm-policy still blocks", () => {
    const keys = VIRTUAL_KEYS_DESIRED_STATE.keys.map((key) =>
      key.name === "temporal-agent-task"
        ? { ...key, cutoverBlocker: "Its budget needs a decision" }
        : key,
    );
    expect(() =>
      llmWorkloadKeyEnvVars(newChart(), ["temporal-agent-task"], keys),
    ).toThrow(
      "temporal-agent-task cannot move to its own key yet: Its budget needs a decision",
    );
  });

  test.each(SINGLE_KEY)(
    "refuses %s, whose worker keeps a single key",
    (workload) => {
      expect(() => llmWorkloadKeyEnvVars(newChart(), [workload])).toThrow(
        "keeps a single key",
      );
    },
  );

  test("refuses a workload named twice", () => {
    expect(() =>
      llmWorkloadKeyEnvVars(newChart(), ["storm-brain-v2", "storm-brain-v2"]),
    ).toThrow("storm-brain-v2 is named twice");
  });
});

/**
 * Snapshot of every gateway key variable and secret source rendered across the
 * cluster charts. Moving a workload to its own key updates this list.
 */
test("rendered manifests read declared per-workload and shared gateway keys", async () => {
  const app = new App();
  await setupCharts(app);
  const variables = app.charts.flatMap((chart) =>
    environmentOf(chart.toJson()).filter((entry) =>
      /^LLM_GATEWAY_(?:WORKLOADS|API_KEY)/u.test(entry.name),
    ),
  );
  expect(new Set(variables.map((entry) => entry.name))).toEqual(
    new Set([
      "LLM_GATEWAY_API_KEY",
      "LLM_GATEWAY_API_KEY_SCOUT_BETA_VOICE",
      "LLM_GATEWAY_API_KEY_SCOUT_PROD_VOICE",
      "LLM_GATEWAY_API_KEY_STREAMBOT_CURATORS",
      "LLM_GATEWAY_API_KEY_STREAMBOT_VOICE",
      "LLM_GATEWAY_API_KEY_TEMPORAL_GLITTER_CONTEXT",
      "LLM_GATEWAY_API_KEY_TEMPORAL_HOMELAB_AUDIT",
      "LLM_GATEWAY_API_KEY_TEMPORAL_REDDIT_OUTREACH",
      "LLM_GATEWAY_API_KEY_TEMPORAL_RENOVATE_ENRICHMENT",
      "LLM_GATEWAY_API_KEY_TEMPORAL_RENOVATE_PROPOSAL",
      "LLM_GATEWAY_API_KEY_TEMPORAL_SECURITY_ASSESSMENT",
      "LLM_GATEWAY_API_KEY_TEMPORAL_STORM_PROMOTION",
      "LLM_GATEWAY_WORKLOADS",
    ]),
  );
  const sources = variables
    .filter((entry) => entry.name !== "LLM_GATEWAY_WORKLOADS")
    .map((entry) => {
      const source = entry.valueFrom?.secretKeyRef;
      return `${source?.name ?? "none"}/${source?.key ?? "none"}`;
    });
  expect([...new Set(sources)].toSorted()).toMatchInlineSnapshot(`
    [
      "antispam-llm-gateway/LLM_GATEWAY_API_KEY",
      "finance-llm-gateway/LLM_GATEWAY_API_KEY",
      "media-api-llm-gateway/LLM_GATEWAY_API_KEY",
      "media-network-llm-gateway/LLM_GATEWAY_API_KEY",
      "media-streambot-openai/LLM_GATEWAY_API_KEY",
      "orange-secrets/LLM_GATEWAY_API_KEY",
      "scout-beta-scout-for-lol-1p/LLM_GATEWAY_API_KEY",
      "scout-beta-voice-llm-gateway/LLM_GATEWAY_API_KEY",
      "scout-prod-scout-for-lol-1p/LLM_GATEWAY_API_KEY",
      "scout-prod-voice-llm-gateway/LLM_GATEWAY_API_KEY",
      "storm-brain-secrets/LLM_GATEWAY_API_KEY",
      "streambot-curators-llm-gateway/LLM_GATEWAY_API_KEY",
      "streambot-voice-llm-gateway/LLM_GATEWAY_API_KEY",
      "support-drafting-llm-gateway/LLM_GATEWAY_API_KEY",
      "tasknotes-tasknotes-1p/LLM_GATEWAY_API_KEY",
      "temporal-glitter-context-llm-gateway/LLM_GATEWAY_API_KEY",
      "temporal-homelab-audit-llm-gateway/LLM_GATEWAY_API_KEY",
      "temporal-reddit-outreach-llm-gateway/LLM_GATEWAY_API_KEY",
      "temporal-renovate-enrichment-llm-gateway/LLM_GATEWAY_API_KEY",
      "temporal-renovate-proposal-llm-gateway/LLM_GATEWAY_API_KEY",
      "temporal-security-assessment-llm-gateway/LLM_GATEWAY_API_KEY",
      "temporal-storm-promotion-llm-gateway/LLM_GATEWAY_API_KEY",
      "temporal-temporal-worker-1p/LLM_GATEWAY_API_KEY",
    ]
  `);
}, 120_000);
