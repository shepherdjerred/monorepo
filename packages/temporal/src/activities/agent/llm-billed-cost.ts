import { Context } from "@temporalio/activity";
import {
  llmBilledCostUsd,
  llmBilledProjectCapUsd,
  llmBilledKeyCostUsd,
  llmBilledKeyTokens,
  llmBilledReconciliationLastSuccessTimestampSeconds,
  llmBilledTokens,
} from "#observability/metrics.ts";
import {
  fetchOpenAiBilling,
  fetchOpenAiProjectCaps,
} from "#shared/llm-billing/openai.ts";
import { fetchAnthropicBilling } from "#shared/llm-billing/anthropic.ts";
import type { LlmBillingSnapshot } from "#shared/llm-billing/shared.ts";

function requiredEnvironment(name: string): string {
  const value = Bun.env[name];
  if (value === undefined || value.length === 0) {
    throw new Error(`${name} is required for LLM billed-cost reconciliation`);
  }
  return value;
}

type BillingProvider = "openai" | "anthropic";

type BilledCostLabelSet = {
  readonly account_id: string;
  readonly account: string;
  readonly account_status: "active" | "archived";
};

const billedCostAccounts = new Map<
  BillingProvider,
  readonly BilledCostLabelSet[]
>();

function publishCosts(
  provider: BillingProvider,
  costs: LlmBillingSnapshot["costs"],
): void {
  for (const previous of billedCostAccounts.get(provider) ?? []) {
    llmBilledCostUsd.remove({ provider, ...previous, window: "today" });
    llmBilledCostUsd.remove({ provider, ...previous, window: "7d" });
    llmBilledCostUsd.remove({ provider, ...previous, window: "mtd" });
  }

  const labelSets: BilledCostLabelSet[] = [];
  for (const cost of costs) {
    const accountLabels: BilledCostLabelSet = {
      account_id: cost.accountId,
      account: cost.account,
      account_status: cost.archived ? "archived" : "active",
    };
    labelSets.push(accountLabels);
    const labels = { provider, ...accountLabels };
    llmBilledCostUsd.set({ ...labels, window: "today" }, cost.todayUsd);
    llmBilledCostUsd.set(
      { ...labels, window: "7d" },
      cost.trailingSevenDaysUsd,
    );
    llmBilledCostUsd.set({ ...labels, window: "mtd" }, cost.monthToDateUsd);
  }
  billedCostAccounts.set(provider, labelSets);
}

function errorForProvider(provider: BillingProvider, error: unknown): Error {
  return new Error(`${provider} billing reconciliation failed`, {
    cause: error,
  });
}

export type LlmBilledCostActivities = typeof llmBilledCostActivities;

export const llmBilledCostActivities = {
  /**
   * Export every OpenAI project's and Anthropic workspace's billed spend as
   * gauges. Alerting and the catalog-versus-billed comparison live in
   * Prometheus and Grafana, where the catalog series already is.
   *
   * Each provider is reconciled independently: one provider's cost API being
   * down must not blank the other's gauges, and each gets its own freshness
   * timestamp so a stale feed is visible per provider.
   */
  async reconcileLlmBilledCost(): Promise<LlmBillingSnapshot> {
    const now = new Date();
    const signal = Context.current().cancellationSignal;
    const observed = Math.floor(now.getTime() / 1000);
    const [openAiResult, anthropicResult, projectCapResult] =
      await Promise.allSettled([
        Promise.resolve().then(() =>
          fetchOpenAiBilling({
            adminKey: requiredEnvironment("OPENAI_ADMIN_KEY"),
            now,
            cancellationSignal: signal,
          }),
        ),
        Promise.resolve().then(() =>
          fetchAnthropicBilling({
            adminKey: requiredEnvironment("ANTHROPIC_ADMIN_API_KEY"),
            now,
            cancellationSignal: signal,
          }),
        ),
        Promise.resolve().then(() =>
          fetchOpenAiProjectCaps({
            adminKey: requiredEnvironment("OPENAI_ADMIN_KEY"),
            cancellationSignal: signal,
          }),
        ),
      ]);

    const errors: Error[] = [];
    const costs: LlmBillingSnapshot["costs"][number][] = [];
    let tokens: LlmBillingSnapshot["tokens"] = [];
    let keyCosts: LlmBillingSnapshot["keyCosts"] = [];
    let keyTokens: LlmBillingSnapshot["keyTokens"] = [];

    llmBilledProjectCapUsd.reset();
    if (projectCapResult.status === "fulfilled") {
      for (const cap of projectCapResult.value) {
        llmBilledProjectCapUsd.set(
          {
            provider: "openai",
            account_id: cap.projectId,
            account: cap.account,
            cap_status: "api-managed",
          },
          cap.capUsd,
        );
      }
    } else {
      errors.push(
        new Error("OpenAI project cap reconciliation failed", {
          cause: projectCapResult.reason,
        }),
      );
    }

    if (openAiResult.status === "fulfilled") {
      const openAi = openAiResult.value;
      publishCosts("openai", openAi.costs);
      costs.push(...openAi.costs);
      tokens = openAi.tokens;
      llmBilledTokens.reset();
      for (const row of openAi.tokens) {
        llmBilledTokens.set(
          {
            provider: row.provider,
            account: row.account,
            model: row.model,
            service_tier: row.serviceTier,
            type: row.type,
          },
          row.tokens,
        );
      }
      llmBilledReconciliationLastSuccessTimestampSeconds.set(
        { provider: "openai" },
        observed,
      );
    } else {
      errors.push(errorForProvider("openai", openAiResult.reason));
    }

    if (anthropicResult.status === "fulfilled") {
      const anthropic = anthropicResult.value;
      publishCosts("anthropic", anthropic.costs);
      costs.push(...anthropic.costs);
      keyCosts = anthropic.keyCosts;
      keyTokens = anthropic.keyTokens;
      llmBilledKeyCostUsd.reset();
      for (const row of anthropic.keyCosts) {
        const labels = {
          provider: row.provider,
          account: row.account,
          api_key: row.apiKey,
          model: row.model,
          service_tier: row.serviceTier,
          context_window: row.contextWindow,
        };
        llmBilledKeyCostUsd.set({ ...labels, window: "today" }, row.todayUsd);
        llmBilledKeyCostUsd.set(
          { ...labels, window: "7d" },
          row.trailingSevenDaysUsd,
        );
      }
      llmBilledKeyTokens.reset();
      for (const row of anthropic.keyTokens) {
        llmBilledKeyTokens.set(
          {
            provider: row.provider,
            account: row.account,
            api_key: row.apiKey,
            model: row.model,
            service_tier: row.serviceTier,
            context_window: row.contextWindow,
            type: row.type,
          },
          row.tokens,
        );
      }
      llmBilledReconciliationLastSuccessTimestampSeconds.set(
        { provider: "anthropic" },
        observed,
      );
    } else {
      errors.push(errorForProvider("anthropic", anthropicResult.reason));
    }

    if (errors.length > 0) {
      throw new AggregateError(errors, "LLM billing reconciliation incomplete");
    }

    return {
      observedAt: now.toISOString(),
      costs,
      tokens,
      keyCosts,
      keyTokens,
    };
  },
};
