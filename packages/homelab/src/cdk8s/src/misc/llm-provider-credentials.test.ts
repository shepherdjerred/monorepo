import { App, Chart, Testing } from "cdk8s";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { VIRTUAL_KEYS_DESIRED_STATE } from "@shepherdjerred/llm-policy";
import { GATEWAY_WORKLOADS } from "@shepherdjerred/llm-policy/workloads";
import { takeGatewayWorkloadKeys } from "@shepherdjerred/llm-runtime/gateway-workloads";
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

// These share a worker, and its user, with untrusted code.
const UNISOLATED = [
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
              !UNISOLATED.some((unisolated) => unisolated === name),
          )
        : [],
    );
    const variables = llmWorkloadKeyEnvVars(newChart(), workloads);
    const env: Record<string, string | undefined> = Object.fromEntries(
      Object.entries(variables).map(([name, value]) => [
        name,
        value.value ?? "key",
      ]),
    );
    takeGatewayWorkloadKeys(env);
    expect(env).toEqual({});
  });

  test("refuses a workload that llm-policy still blocks", () => {
    for (const key of VIRTUAL_KEYS_DESIRED_STATE.keys) {
      if (key.cutoverBlocker === undefined) continue;
      const blocked = GATEWAY_WORKLOADS.filter(
        (name) =>
          name === key.name &&
          !UNISOLATED.some((unisolated) => unisolated === name),
      );
      if (blocked.length === 0) continue;
      expect(() => llmWorkloadKeyEnvVars(newChart(), blocked)).toThrow(
        `${key.name} cannot move to its own key yet`,
      );
    }
  });

  test.each(UNISOLATED)("refuses %s, which has no isolation", (workload) => {
    expect(() => llmWorkloadKeyEnvVars(newChart(), [workload])).toThrow(
      "runs untrusted code as its own user and must keep a single key",
    );
  });

  test("refuses a workload named twice", () => {
    expect(() =>
      llmWorkloadKeyEnvVars(newChart(), ["storm-brain-v2", "storm-brain-v2"]),
    ).toThrow("storm-brain-v2 is named twice");
  });
});

/**
 * No workload has moved yet, so every process still reads the shared variable
 * from the Secret it always did. Moving a workload changes this list.
 */
test("the rendered manifests still read only the shared gateway key", async () => {
  const app = new App();
  await setupCharts(app);
  const variables = app.charts.flatMap((chart) =>
    environmentOf(chart.toJson()).filter((entry) =>
      /^LLM_GATEWAY_(?:WORKLOADS|API_KEY)/u.test(entry.name),
    ),
  );
  expect(new Set(variables.map((entry) => entry.name))).toEqual(
    new Set(["LLM_GATEWAY_API_KEY"]),
  );
  const sources = variables.map((entry) => {
    const source = entry.valueFrom?.secretKeyRef;
    return `${source?.name ?? "none"}/${source?.key ?? "none"}`;
  });
  expect([...new Set(sources)].toSorted()).toMatchInlineSnapshot(`
    [
      "media-media-config/LLM_GATEWAY_API_KEY",
      "media-streambot-openai/LLM_GATEWAY_API_KEY",
      "scout-beta-scout-for-lol-1p/LLM_GATEWAY_API_KEY",
      "scout-prod-scout-for-lol-1p/LLM_GATEWAY_API_KEY",
      "storm-brain-secrets/LLM_GATEWAY_API_KEY",
      "tasknotes-tasknotes-1p/LLM_GATEWAY_API_KEY",
      "temporal-temporal-worker-1p/LLM_GATEWAY_API_KEY",
    ]
  `);
}, 120_000);
