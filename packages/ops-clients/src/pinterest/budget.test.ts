import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_DAILY_BUDGET_MICROS,
  computeAccountDailyBudget,
  dollarsToMicros,
  formatMicrosUsd,
  simulateAdGroupBudgetChange,
  simulateCampaignBudgetChange,
} from "./budget.ts";
import type { PinterestAdGroup, PinterestCampaign } from "./schemas.ts";

const baseCampaigns: readonly PinterestCampaign[] = [
  {
    id: "c1",
    name: "Storm Leads",
    status: "ACTIVE",
    daily_spend_cap: dollarsToMicros(6),
  },
  {
    id: "c2",
    name: "Paused Campaign",
    status: "PAUSED",
    daily_spend_cap: dollarsToMicros(20),
  },
];

const baseAdGroups: readonly PinterestAdGroup[] = [
  {
    id: "ag1",
    campaign_id: "c1",
    name: "Friendly Pins",
    status: "ACTIVE",
    budget_type: "DAILY",
    budget_in_micro_currency: dollarsToMicros(6),
  },
];

describe("pinterest $10/day budget guardrail", () => {
  it("sums active campaign daily caps and ignores paused campaigns", () => {
    const summary = computeAccountDailyBudget(baseCampaigns, baseAdGroups);
    expect(summary.activeDailyMicros).toBe(6_000_000);
    expect(summary.limitMicros).toBe(DEFAULT_MAX_DAILY_BUDGET_MICROS);
    expect(summary.remainingMicros).toBe(4_000_000);
    expect(summary.exceeded).toBe(false);
    expect(summary.uncappedActiveIds).toEqual([]);
    expect(formatMicrosUsd(summary.activeDailyMicros)).toBe("$6.00");
  });

  it("allows activating a second campaign within the $10/day ceiling", () => {
    const sim = simulateCampaignBudgetChange({
      campaigns: baseCampaigns,
      adGroups: baseAdGroups,
      patches: [
        {
          id: "c2",
          status: "ACTIVE",
          daily_spend_cap: dollarsToMicros(4),
        },
      ],
    });
    expect(sim.allowed).toBe(true);
    expect(sim.after.activeDailyMicros).toBe(10_000_000);
    expect(sim.after.remainingMicros).toBe(0);
  });

  it("refuses mutations that push combined active daily spend above $10/day", () => {
    const sim = simulateCampaignBudgetChange({
      campaigns: baseCampaigns,
      adGroups: baseAdGroups,
      patches: [
        {
          id: "c2",
          status: "ACTIVE",
          daily_spend_cap: dollarsToMicros(5),
        },
      ],
    });
    expect(sim.allowed).toBe(false);
    expect(sim.after.activeDailyMicros).toBe(11_000_000);
    expect(sim.reason).toContain("$11.00/day");
    expect(sim.reason).toContain("$10.00/day");
  });

  it("refuses activating an uncapped campaign with no daily cap", () => {
    const sim = simulateCampaignBudgetChange({
      campaigns: baseCampaigns,
      adGroups: baseAdGroups,
      patches: [{ name: "Uncapped Experiment", status: "ACTIVE" }],
    });
    expect(sim.allowed).toBe(false);
    expect(sim.reason).toContain("uncapped");
  });

  it("sums active DAILY ad groups when the parent campaign has no campaign-level cap", () => {
    const campaigns: PinterestCampaign[] = [
      { id: "c3", name: "Ad-group budgeted", status: "ACTIVE" },
    ];
    const adGroups: PinterestAdGroup[] = [
      {
        id: "ag10",
        campaign_id: "c3",
        name: "Group A",
        status: "ACTIVE",
        budget_type: "DAILY",
        budget_in_micro_currency: dollarsToMicros(5),
      },
    ];

    const ok = simulateAdGroupBudgetChange({
      campaigns,
      adGroups,
      patches: [
        {
          campaign_id: "c3",
          name: "Group B",
          status: "ACTIVE",
          budget_type: "DAILY",
          budget_in_micro_currency: dollarsToMicros(5),
        },
      ],
    });
    expect(ok.allowed).toBe(true);
    expect(ok.after.activeDailyMicros).toBe(10_000_000);

    const blocked = simulateAdGroupBudgetChange({
      campaigns,
      adGroups,
      patches: [
        {
          campaign_id: "c3",
          name: "Group C",
          status: "ACTIVE",
          budget_type: "DAILY",
          budget_in_micro_currency: dollarsToMicros(6),
        },
      ],
    });
    expect(blocked.allowed).toBe(false);
    expect(blocked.after.activeDailyMicros).toBe(11_000_000);

    const lifetimeBlocked = simulateAdGroupBudgetChange({
      campaigns,
      adGroups,
      patches: [
        {
          campaign_id: "c3",
          name: "Lifetime Uncapped",
          status: "ACTIVE",
          budget_type: "LIFETIME",
          budget_in_micro_currency: dollarsToMicros(100),
        },
      ],
    });
    expect(lifetimeBlocked.allowed).toBe(false);
    expect(lifetimeBlocked.reason).toContain("uncapped");
  });
});
