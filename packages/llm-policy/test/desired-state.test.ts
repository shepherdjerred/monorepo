import { expect, test } from "vitest";
import { MODELS } from "@shepherdjerred/llm-models";
import { VIRTUAL_KEYS_DESIRED_STATE as STATE } from "@shepherdjerred/llm-policy";
import { VirtualKeysDesiredStateSchema } from "@shepherdjerred/llm-policy/schema";

/** Models that a caller may use although the catalog has no price for them. */
const UNCATALOGUED = new Set(["whisper-1"]);
const CATALOG = Object.values(MODELS);

function matches(pattern: string, id: string): boolean {
  return pattern.endsWith("*")
    ? id.startsWith(pattern.slice(0, -1))
    : id === pattern;
}

test("every model belongs to a declared provider and every provider has a model", () => {
  for (const key of STATE.keys) {
    if (key.models === "all") continue;
    const used = new Set<string>();
    for (const pattern of key.models) {
      if (UNCATALOGUED.has(pattern)) continue;
      const found = CATALOG.filter((model) => matches(pattern, model.id));
      expect(found, `${key.name}: ${pattern}`).not.toEqual([]);
      for (const model of found) {
        expect(key.providers, `${key.name}: ${pattern}`).toContain(
          model.provider,
        );
        used.add(model.provider);
      }
    }
    expect([...used].toSorted(), key.name).toEqual(key.providers.toSorted());
  }
});

test("a shared budget covers all providers together and each one alone", () => {
  expect(STATE.sharedBudgets.map((entry) => entry.scope)).toEqual([
    "all",
    "openai",
    "anthropic",
    "google",
    "groq",
  ]);
});

const [first] = STATE.keys;
if (first === undefined) throw new Error("The declaration has no keys");

test.each([
  [
    "a repeated name",
    [first, { ...first, onePassword: { item: "other", field: "KEY" } }],
  ],
  ["a shared 1Password field", [first, { ...first, name: "other" }]],
  ["an unknown setting", [{ ...first, rpm: 1 }]],
  ["an empty model list", [{ ...first, models: [] }]],
  ["a wildcard in the middle", [{ ...first, models: ["gpt-*-sol"] }]],
  [
    "a rate limit below twice the measured peak",
    [
      {
        ...first,
        rpmLimit: 19,
        measuredPeak: { caller: "worker", rpm: 10, tpm: 1 },
      },
    ],
  ],
  ["a key without any budget", [{ ...first, budgets: {} }]],
  [
    "a daily hard limit above the monthly one",
    [
      {
        ...first,
        budgets: {
          daily: { softUsd: 1, hardUsd: 9 },
          monthly: { softUsd: 2, hardUsd: 8 },
        },
      },
    ],
  ],
  ["an unknown provider", [{ ...first, providers: ["xai"] }]],
  [
    "a soft limit above the hard one",
    [
      {
        ...first,
        budgets: { ...first.budgets, daily: { softUsd: 9, hardUsd: 1 } },
      },
    ],
  ],
])("%s is refused", (_, keys) => {
  expect(
    VirtualKeysDesiredStateSchema.safeParse({
      sharedBudgets: [],
      keys,
      legacyKeys: [],
    }).success,
  ).toBe(false);
});

test("a key is either declared or legacy, not both", () => {
  const parse = (name: string) =>
    VirtualKeysDesiredStateSchema.safeParse({
      sharedBudgets: [],
      keys: [first],
      legacyKeys: [{ name, reason: "still in use" }],
    }).success;
  expect(parse("other")).toBe(true);
  expect(parse(first.name)).toBe(false);
});
