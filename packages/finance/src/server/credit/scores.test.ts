import {
  scoreChange,
  scoreProblem,
} from "@shepherdjerred/finance/engine/credit-scores.ts";
import { createTestLedger } from "@shepherdjerred/finance/server/testing/ledger.ts";
import { describe, expect, it } from "vitest";
import type { NewScore } from "./scores.ts";

function score(over: Partial<NewScore> = {}): NewScore {
  return {
    bureau: "equifax",
    model: "FICO 8",
    score: 700,
    asOf: "2030-04-01",
    source: null,
    ...over,
  };
}

async function latestOf(l: ReturnType<typeof createTestLedger>) {
  const { bureaus } = await l.store.credit.get();
  return new Map(bureaus.map((entry) => [entry.bureau, entry]));
}

describe("the change in a score", () => {
  it("is against the same bureau and model only", async () => {
    const l = createTestLedger();
    await l.store.credit.record("manual", [
      score({ asOf: "2030-02-01", score: 690 }),
      score({ asOf: "2030-03-01", score: 760, model: "VantageScore 3.0" }),
      score({ asOf: "2030-03-15", score: 610, bureau: "experian" }),
      score({ asOf: "2030-04-01", score: 702 }),
    ]);
    const latest = await latestOf(l);
    expect(latest.get("equifax")?.latest).toMatchObject({
      score: 702,
      model: "FICO 8",
      change: { points: 12, since: "2030-02-01" },
    });
    expect(latest.get("experian")?.latest?.change).toBeNull();
    expect(latest.get("transunion")).toEqual({
      bureau: "transunion",
      latest: null,
      isOld: false,
    });
  });

  it("has nothing to compare when the model is new", () => {
    const old = score();
    const next = score({ model: "FICO 9", asOf: "2030-04-02" });
    expect(scoreChange([old, next], next)).toBeNull();
    expect(scoreChange([old], old)).toBeNull();
  });
});

describe("a score", () => {
  it("fits its model's scale", () => {
    for (const [model, value, isFine] of [
      ["FICO 8", 300, true],
      ["FICO 8", 850, true],
      ["FICO 8", 299, false],
      ["VantageScore 3.0", 851, false],
      ["FICO 8", 700.5, false],
      ["FICO Auto Score 8", 900, true],
      ["FICO Auto Score 8", 901, false],
    ] as const) {
      expect(scoreProblem(model, value) === null).toBe(isFine);
    }
  });

  it("saves all of a form or none of it", async () => {
    const l = createTestLedger();
    await expect(
      l.store.credit.record("manual", [
        score(),
        score({ bureau: "experian", score: 900 }),
      ]),
    ).rejects.toThrow("from 300 to 850");
    await expect(
      l.store.credit.record("manual", [score({ asOf: "2030-04-21" })]),
    ).rejects.toThrow("future");
    const { entries } = await l.store.credit.get();
    expect(entries).toEqual([]);
  });

  it("is old after a little over a month", async () => {
    const l = createTestLedger();
    await l.store.credit.record("manual", [
      score({ asOf: "2030-03-16" }),
      score({ asOf: "2030-03-15", bureau: "experian" }),
    ]);
    const latest = await latestOf(l);
    expect(latest.get("equifax")?.isOld).toBe(false);
    expect(latest.get("experian")?.isOld).toBe(true);
  });

  it("can be corrected and removed, with a record of both", async () => {
    const l = createTestLedger();
    const { ids } = await l.store.credit.record("automatic", [
      score({ asOf: "2030-03-01", score: 680 }),
      score({ score: 770 }),
    ]);
    const [first = "", second = ""] = ids;
    await l.store.credit.correct(second, score({ score: 707, source: "Bank" }));
    const latest = await latestOf(l);
    expect(latest.get("equifax")?.latest).toMatchObject({
      id: second,
      score: 707,
      source: "Bank",
      change: { points: 27 },
    });
    expect(l.state.creditScores.get(second)?.origin).toBe("automatic");
    expect(l.state.audits.at(-1)).toMatchObject({
      action: "credit_score.correct",
      before: { score: 770 },
      after: { score: 707 },
    });
    await l.store.credit.remove(first);
    const { entries } = await l.store.credit.get();
    expect(entries.map((entry) => entry.id)).toEqual([second]);
    await expect(l.store.credit.remove(first)).rejects.toThrow("not found");
    await expect(l.store.credit.correct(first, score())).rejects.toThrow(
      "not found",
    );
  });
});
