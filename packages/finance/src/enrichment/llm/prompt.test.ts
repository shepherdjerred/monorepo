import { describe, expect, it } from "vitest";
import type { LlmCategorizerInput } from "@shepherdjerred/finance/enrichment/types.ts";
import {
  buildClassifyPrompt,
  buildSystemPrompt,
  researchQuery,
} from "./prompt.ts";

function input(
  merchant: string,
  overrides: Partial<LlmCategorizerInput["transaction"]> = {},
): LlmCategorizerInput {
  return {
    transaction: {
      id: "tx-1",
      date: "2026-05-01",
      amountCents: -123_456n,
      merchant,
      accountName: "Example Card",
      status: "review",
      ...overrides,
    },
    candidateCategories: [
      { id: "cat-pets", name: "Pets", type: "expense" },
      { id: "cat-custom", name: "Model Trains", type: "expense" },
    ],
  };
}

describe("researchQuery", () => {
  it("sends only the merchant and a description without long numbers or addresses", () => {
    const query = researchQuery(
      input("Example Kennels #142", {
        originalStatement:
          "EXAMPLE KENNELS 142 ANYTOWN 206-555-0100 jane@example.com 4111 1111 1111",
        notes: "private note",
      }),
    );
    expect(query).toBe(
      JSON.stringify({
        merchant: "Example Kennels #142",
        bankDescription: "EXAMPLE KENNELS 142 ANYTOWN",
      }),
    );
  });

  it.each([
    ["a payment service", input("Zelle to Jane Example")],
    [
      "a payment service in the bank description",
      input("Jane Example", { originalStatement: "VENMO PAYMENT" }),
    ],
    [
      "a transaction with vendor evidence",
      { ...input("Example Shop"), vendor: "amazon" as const },
    ],
    ["a merchant that is only a number", input("5550100123")],
  ])("never searches for %s", (_, value) => {
    expect(researchQuery(value)).toBeUndefined();
  });
});

describe("prompts", () => {
  it("lists every category with its type, and guidance where there is some", () => {
    const value = input("Example Kennels");
    const prompt = buildClassifyPrompt(value, value.candidateCategories);
    expect(prompt).toContain("- Pets (expense): Pet food");
    expect(prompt).toContain("- Model Trains (expense)\n");
    expect(prompt).toContain('"amount": "-$1,234.56"');
  });

  it("puts the person's own notes in the system prompt, and only when there are some", () => {
    expect(buildSystemPrompt("Example Kennels is Pets", "classify")).toContain(
      "override the rules above:\nExample Kennels is Pets",
    );
    expect(buildSystemPrompt("  ", "classify")).not.toContain("own notes");
  });
});
