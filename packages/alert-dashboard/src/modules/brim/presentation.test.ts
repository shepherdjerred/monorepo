import { describe, expect, it } from "vitest";

import { costLabel } from "./presentation.tsx";
import type { UsageTotals } from "./schema.ts";

function totals(overrides: Partial<UsageTotals>): UsageTotals {
  return {
    events: 1,
    totalTokens: 1100,
    costUsd: 0,
    costComplete: true,
    ...overrides,
  };
}

describe("Brim costLabel", () => {
  it("renders em-dash when nothing was priced (costComplete false and costUsd 0)", () => {
    expect(costLabel(totals({ costUsd: 0, costComplete: false }))).toBe("—");
  });

  it("renders lower bound when partially priced with non-zero cost", () => {
    expect(costLabel(totals({ costUsd: 1.5, costComplete: false }))).toBe(
      "≥ $1.50",
    );
  });

  it("renders exact currency when complete", () => {
    expect(costLabel(totals({ costUsd: 14.52, costComplete: true }))).toBe(
      "$14.52",
    );
    expect(costLabel(totals({ costUsd: 0, costComplete: true }))).toBe("$0.00");
  });
});
