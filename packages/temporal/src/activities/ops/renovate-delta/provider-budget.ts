import {
  providerBudgetFailure,
  type ProviderBudgetExceeded,
} from "#lib/agent-runner/provider-budget.ts";
import { createStructuredLogger } from "#observability/logging.ts";
import { providerBudgetDeferredTotal } from "#observability/metrics-ai-budget.ts";

const log = createStructuredLogger("ops.renovate-delta");

/** Shared by synthesis and web research within one enrichment run. */
export class RenovateProviderBudget {
  failure: ProviderBudgetExceeded | undefined;

  readonly run = async <T>(request: () => Promise<T>): Promise<T> => {
    if (this.failure !== undefined) throw this.failure;
    try {
      return await request();
    } catch (error) {
      const failure = providerBudgetFailure(error);
      if (failure === undefined) throw error;
      this.failure ??= failure;
      throw failure;
    }
  };

  /** Keep a quota response from looking like a completed negative or fallback. */
  attempt() {
    const state = { deferred: false };
    const run = async <T>(request: () => Promise<T>): Promise<T> => {
      try {
        return await this.run(request);
      } catch (error) {
        state.deferred ||= providerBudgetFailure(error) !== undefined;
        throw error;
      }
    };
    return { state, run };
  }

  report(deferredSynthesis: number, deferredResearch: number) {
    if (this.failure === undefined) return;
    const { code } = this.failure;
    providerBudgetDeferredTotal.inc({ workload: "renovate-enrichment", code });
    log("warning", "Renovate enrichment deferred by provider budget", {
      code,
      deferredSynthesis,
      deferredResearch,
    });
    return { code, deferredResearch };
  }
}
