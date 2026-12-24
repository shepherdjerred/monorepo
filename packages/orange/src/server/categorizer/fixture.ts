import type { HnBehaviorConfig } from "@shepherdjerred/orange/config.ts";
import { createFixtureContentResolver } from "@shepherdjerred/orange/server/content-resolver/index.ts";
import type { HnUpstream } from "@shepherdjerred/orange/server/hn-upstream/types.ts";
import type { HnMetrics } from "@shepherdjerred/orange/server/metrics.ts";
import type { HnStore } from "@shepherdjerred/orange/server/store-types.ts";
import { fixtureEvaluator } from "./evaluator.ts";
import { createCategorizer, type Categorizer } from "./service.ts";

/** A categorizer that never leaves the process, for fixture mode and tests. */
export function createFixtureCategorizer(deps: {
  readonly store: HnStore;
  readonly upstream: HnUpstream;
  readonly behavior: HnBehaviorConfig;
  readonly metrics: HnMetrics;
}): Categorizer {
  return createCategorizer({
    ...deps,
    resolver: createFixtureContentResolver(),
    evaluate: fixtureEvaluator,
    reportError: (error) => {
      throw error;
    },
  });
}
