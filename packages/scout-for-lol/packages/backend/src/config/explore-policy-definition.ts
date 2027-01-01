import { z } from "zod";
import {
  DEFAULT_EXPLORE_QUOTA_LIMITS,
  DEFAULT_EXPLORE_SOLO_QUOTA_LIMITS,
} from "#src/configuration/explore-quota.ts";
import {
  DEFAULT_EXPLORE_SOLO_SPEND_POLICY,
  DEFAULT_EXPLORE_SPEND_POLICY,
} from "#src/configuration/explore-spend.ts";
import {
  flagValueKind,
  flagValueSchema,
} from "@shepherdjerred/feature-flags/flag-value-schemas.ts";

/**
 * Whose budget a question draws from: people who share a server with Scout,
 * or people who do not. Neither can spend the other's.
 */
export const ExplorePoolSchema = z.enum(["server", "solo"]);
export type ExplorePool = z.infer<typeof ExplorePoolSchema>;

/**
 * Explore's money and question ceilings, once for people who share a server
 * and once for people who do not. Spread into `dynamic.ts`, which owns the
 * snapshot they are read from.
 */
export const EXPLORE_POLICY_DEFINITION = {
  exploreSpendPolicy: {
    schema: flagValueSchema("scout-explore-spend-policy"),
    sources: ["flag", "default"],
    default: DEFAULT_EXPLORE_SPEND_POLICY,
    names: { flag: "scout-explore-spend-policy" },
  },
  exploreSoloSpendPolicy: {
    schema: flagValueSchema("scout-explore-solo-spend-policy"),
    sources: ["flag", "default"],
    default: DEFAULT_EXPLORE_SOLO_SPEND_POLICY,
    names: { flag: "scout-explore-solo-spend-policy" },
  },
  /**
   * Explore's question ceilings, as one object.
   *
   * Flag-capable because these bound model spend: a cost surprise should be
   * answerable by moving the ceiling, not by waiting for a deploy. The schema
   * rejects a partially-sane policy rather than letting one through, since an
   * unreachable window refuses requests while naming a limit the caller has
   * not actually reached.
   */
  exploreQuotaLimits: {
    schema: flagValueSchema("scout-explore-quota-limits"),
    sources: ["flag", "env", "default"],
    default: DEFAULT_EXPLORE_QUOTA_LIMITS,
    names: {
      flag: "scout-explore-quota-limits",
      env: "EXPLORE_QUOTA_LIMITS",
    },
  },
  exploreSoloQuotaLimits: {
    schema: flagValueSchema("scout-explore-solo-quota-limits"),
    sources: ["flag", "default"],
    default: DEFAULT_EXPLORE_SOLO_QUOTA_LIMITS,
    names: { flag: "scout-explore-solo-quota-limits" },
  },
} as const;

export const EXPLORE_POLICY_FLAG_KINDS = {
  exploreSpendPolicy: flagValueKind("scout-explore-spend-policy"),
  exploreSoloSpendPolicy: flagValueKind("scout-explore-solo-spend-policy"),
  exploreQuotaLimits: flagValueKind("scout-explore-quota-limits"),
  exploreSoloQuotaLimits: flagValueKind("scout-explore-solo-quota-limits"),
};

/** What the snapshot holds before its first refresh. */
export const EXPLORE_POLICY_SEED = {
  exploreSpendPolicy: DEFAULT_EXPLORE_SPEND_POLICY,
  exploreSoloSpendPolicy: DEFAULT_EXPLORE_SOLO_SPEND_POLICY,
  exploreSoloQuotaLimits: DEFAULT_EXPLORE_SOLO_QUOTA_LIMITS,
};
