import { hostname } from "node:os";
import type { RuntimeFetch } from "./types.ts";

/** Default tailnet OTLP/HTTP metrics receiver (alloy-gateway:4319). */
export const DEFAULT_EXTERNAL_METRICS_URL =
  "https://otlp-metrics.tailnet-1a49.ts.net/v1/metrics";

const PUSH_TIMEOUT_MS = 2000;

export type ExternalLlmUsageSummary = {
  readonly tool: string;
  readonly workload: string;
  readonly provider: string;
  readonly model: string;
  readonly serviceTier: string;
  readonly costUsd: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
};

export type PushExternalMetricsOptions = {
  /** Override endpoint URL; empty string disables pushing. */
  readonly url?: string | undefined;
  readonly fetch?: RuntimeFetch | undefined;
  readonly nowMs?: number | undefined;
  readonly instanceId?: string | undefined;
};

type OtlpAttribute = {
  readonly key: string;
  readonly value: { readonly stringValue: string };
};

function attr(key: string, value: string): OtlpAttribute {
  return { key, value: { stringValue: value } };
}

/**
 * Resolve whether an out-of-cluster CLI run should push `llm_external_*`
 * telemetry. Inside Kubernetes pods, Prometheus already scrapes in-process
 * `llm_cost_usd_total`, so pushing external metrics is skipped unless
 * `LLM_EXTERNAL_METRICS_URL` is explicitly set.
 */
export function resolveExternalMetricsUrl(
  explicitUrl: string | undefined,
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): string | undefined {
  if (explicitUrl !== undefined) {
    return explicitUrl.length > 0 ? explicitUrl : undefined;
  }
  const fromEnv = env["LLM_EXTERNAL_METRICS_URL"];
  if (fromEnv !== undefined) {
    return fromEnv.length > 0 ? fromEnv : undefined;
  }
  if (env["KUBERNETES_SERVICE_HOST"] !== undefined) {
    return undefined;
  }
  if (env["NODE_ENV"] === "test" || env["VITEST"] !== undefined) {
    return undefined;
  }
  return DEFAULT_EXTERNAL_METRICS_URL;
}

/** Build an OTLP/HTTP JSON metrics payload matching `alloy-gateway`'s `llm_external_*` allowlist. */
export function buildExternalMetricsPayload(
  rows: readonly ExternalLlmUsageSummary[],
  options: {
    readonly startedAtMs?: number;
    readonly nowMs?: number;
    readonly instanceId?: string;
  } = {},
): Record<string, unknown> {
  const endMs = Math.floor(options.nowMs ?? Date.now());
  const startMs = Math.min(
    Math.floor(options.startedAtMs ?? endMs - 1000),
    endMs - 1,
  );
  const startNs = String(BigInt(startMs) * 1_000_000n);
  const nowNs = String(BigInt(endMs) * 1_000_000n);
  const costPoints: Record<string, unknown>[] = [];
  const tokenPoints: Record<string, unknown>[] = [];

  for (const row of rows) {
    const baseAttrs = [
      attr("tool", row.tool),
      attr("workload", row.workload),
      attr("provider", row.provider),
      attr("model", row.model),
      attr("service_tier", row.serviceTier),
    ];
    if (row.costUsd > 0) {
      costPoints.push({
        attributes: baseAttrs,
        startTimeUnixNano: startNs,
        timeUnixNano: nowNs,
        asDouble: row.costUsd,
      });
    }
    const tokenEntries = [
      ["input", row.inputTokens],
      ["output", row.outputTokens],
      ["cache_read", row.cacheReadTokens],
      ["cache_write", row.cacheWriteTokens],
    ] as const;
    for (const [tokenType, count] of tokenEntries) {
      if (count > 0) {
        tokenPoints.push({
          attributes: [...baseAttrs, attr("type", tokenType)],
          startTimeUnixNano: startNs,
          timeUnixNano: nowNs,
          asInt: String(Math.round(count)),
        });
      }
    }
  }

  const metrics: Record<string, unknown>[] = [];
  if (costPoints.length > 0) {
    metrics.push({
      name: "llm_external_cost_usd_total",
      description:
        "External pay-as-you-go LLM spend reported by out-of-cluster CLI and batch callers",
      unit: "USD",
      sum: {
        aggregationTemporality: 2,
        isMonotonic: true,
        dataPoints: costPoints,
      },
    });
  }
  if (tokenPoints.length > 0) {
    metrics.push({
      name: "llm_external_tokens_total",
      description:
        "External pay-as-you-go LLM tokens reported by out-of-cluster CLI and batch callers",
      unit: "1",
      sum: {
        aggregationTemporality: 2,
        isMonotonic: true,
        dataPoints: tokenPoints,
      },
    });
  }

  return {
    resourceMetrics: [
      {
        resource: {
          attributes: [
            attr("service.name", "llm-runtime-external"),
            attr("service.instance.id", options.instanceId ?? hostname()),
          ],
        },
        scopeMetrics: [
          {
            scope: { name: "@shepherdjerred/llm-runtime" },
            metrics,
          },
        ],
      },
    ],
  };
}

/**
 * Best-effort, fail-open push of external CLI/batch LLM usage to the homelab
 * tailnet OTLP metrics receiver. Never throws or blocks long-running scripts
 * when run off-tailnet.
 */
export async function pushExternalLlmMetrics(
  rows: readonly ExternalLlmUsageSummary[],
  options: PushExternalMetricsOptions = {},
): Promise<boolean> {
  if (rows.length === 0) {
    return false;
  }
  const url = resolveExternalMetricsUrl(options.url);
  if (url === undefined) {
    return false;
  }
  const payload = buildExternalMetricsPayload(rows, {
    ...(options.nowMs === undefined ? {} : { nowMs: options.nowMs }),
    ...(options.instanceId === undefined
      ? {}
      : { instanceId: options.instanceId }),
  });
  const fetcher: RuntimeFetch =
    options.fetch ?? ((input, init) => fetch(input, init));
  try {
    const response = await fetcher(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export type BatchUsageOutcomeLike =
  | {
      readonly status: "succeeded";
      readonly customId: string;
      readonly costUsd: number;
      readonly usage: {
        readonly inputTokens: number;
        readonly outputTokens: number;
        readonly cacheReadTokens: number;
        readonly cacheWriteTokens: number;
      };
    }
  | { readonly status: string };

/** Aggregate succeeded batch outcomes per model into external-metrics summaries. */
export function summarizeBatchExternalUsage(input: {
  readonly service: string;
  readonly workload: string;
  readonly models: ReadonlyMap<string, string>;
  readonly outcomes: readonly BatchUsageOutcomeLike[];
}): ExternalLlmUsageSummary[] {
  const byModel = new Map<string, ExternalLlmUsageSummary>();
  for (const outcome of input.outcomes) {
    if (outcome.status !== "succeeded" || !("usage" in outcome)) {
      continue;
    }
    const model = input.models.get(outcome.customId);
    if (model === undefined) {
      continue;
    }
    const existing = byModel.get(model);
    byModel.set(model, {
      tool: input.service,
      workload: input.workload,
      provider: "anthropic",
      model,
      serviceTier: "batch",
      costUsd: (existing?.costUsd ?? 0) + outcome.costUsd,
      inputTokens: (existing?.inputTokens ?? 0) + outcome.usage.inputTokens,
      outputTokens: (existing?.outputTokens ?? 0) + outcome.usage.outputTokens,
      cacheReadTokens:
        (existing?.cacheReadTokens ?? 0) + outcome.usage.cacheReadTokens,
      cacheWriteTokens:
        (existing?.cacheWriteTokens ?? 0) + outcome.usage.cacheWriteTokens,
    });
  }
  return [...byModel.values()];
}
