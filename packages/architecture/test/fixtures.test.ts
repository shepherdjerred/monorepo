import { describe, expect, it } from "vitest";
import { resolveArchitecture } from "#src/definition.ts";
import { assignFixtures } from "#src/fixtures.ts";

const rule = (name: string, from: string) => ({
  name,
  comment: "for the test",
  from,
  to: ["server"],
});

function assign(definition: unknown, ...files: string[]) {
  return Object.fromEntries(
    assignFixtures(resolveArchitecture(definition), "fixtures", files),
  );
}

describe("assignFixtures", () => {
  const samePrefix = {
    boundaries: [
      rule("explore-asks", "explore"),
      rule("explore-match-draws", "explore-match"),
    ],
  };
  const nested = {
    boundaries: [
      rule("league-plays", "league"),
      rule("riot-fetches", "league/api"),
    ],
  };

  it("matches a fixture named after a rule, with or without a suffix", () => {
    expect(
      assign(
        samePrefix,
        "explore-asks.ts",
        "explore-match-draws.imports-http.tsx",
        "explore-match-draws.ts",
      ),
    ).toEqual({
      "explore-asks": ["explore-asks.ts"],
      "explore-match-draws": [
        "explore-match-draws.imports-http.tsx",
        "explore-match-draws.ts",
      ],
    });
  });

  it("still matches a prefix that fits one rule", () => {
    expect(assign(nested, "league-imports-http.ts", "riot-fetches.ts")).toEqual(
      {
        "league-plays": ["league-imports-http.ts"],
        "riot-fetches": ["riot-fetches.ts"],
      },
    );
  });

  it.each([
    ["a shared prefix", samePrefix, "explore-match-imports-http.ts"],
    ["a nested layer", nested, "league-api-imports-http.ts"],
    [
      "two rules from one layer",
      { boundaries: [rule("one", "domain"), rule("two", "domain")] },
      "domain-imports-http.ts",
    ],
    [
      "owners whose names share a prefix",
      {
        owners: [
          { name: "store", comment: "why", module: "store" },
          { name: "store-rows", comment: "why", module: "rows" },
        ],
      },
      "owned-store-rows-imported.ts",
    ],
  ])("refuses a prefix that fits two rules: %s", (_case, definition, file) => {
    expect(() => assign(definition, file)).toThrow(
      /matches .+ and .+; name it after the rule it proves/u,
    );
  });

  it("refuses a rule without a fixture and a fixture without a rule", () => {
    expect(() => assign(samePrefix, "explore-asks.ts")).toThrow(
      /"explore-match-draws" has no negative fixture/u,
    );
    expect(() => assign(samePrefix, "league-imports-http.ts")).toThrow(
      /does not match any boundary or owner/u,
    );
  });
});
