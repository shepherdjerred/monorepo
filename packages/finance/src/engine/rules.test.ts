import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import type { CategoryPurpose } from "./flows.ts";
import type { CategorizationRuleDef } from "./hints-parser.ts";
import { applyTransferGuard, evaluateRules, parseHintsTxt } from "./rules.ts";

describe("rules engine & Transfer Guard", () => {
  const purposes = new Map<string, CategoryPurpose>([
    ["cat-groceries", "expense"],
    ["cat-dining", "expense"],
    ["cat-salary", "income"],
    ["cat-cc-payment", "transfer"],
  ]);

  test("evaluates rules deterministically by priority and enforces Transfer Guard", () => {
    const rules: CategorizationRuleDef[] = [
      {
        id: "rule-2",
        name: "Rename Costco",
        priority: 20,
        isEnabled: true,
        matchField: "merchant",
        matchOperator: "contains",
        matchPattern: "costco",
        targetCategoryId: "cat-groceries",
        targetMerchantName: "Costco Wholesale",
        addTags: ["bulk"],
      },
      {
        id: "rule-1",
        name: "Misconfigured transfer flip",
        priority: 10,
        isEnabled: true,
        matchField: "merchant",
        matchOperator: "contains",
        matchPattern: "costco",
        targetCategoryId: "cat-cc-payment",
      },
    ];

    const result = evaluateRules(
      {
        merchantName: "COSTCO WHSE #102",
        accountName: "Chase Sapphire",
        amountCents: -14_250n,
        currentCategoryId: "cat-dining",
        currentPurpose: "expense",
      },
      rules,
      purposes,
    );

    // rule-1 (expense -> transfer) MUST be blocked by Transfer Guard
    expect(result.blockedByTransferGuard).toHaveLength(1);
    expect(result.blockedByTransferGuard[0]?.ruleId).toBe("rule-1");
    expect(result.blockedByTransferGuard[0]?.fromType).toBe("expense");
    expect(result.blockedByTransferGuard[0]?.toType).toBe("transfer");

    // rule-2 (expense -> expense) MUST succeed
    expect(result.categoryId).toBe("cat-groceries");
    expect(result.merchantName).toBe("Costco Wholesale");
    expect(result.tags).toContain("bulk");
  });

  test("parses hints.txt syntax with comments, prefixes, regex, and tags", () => {
    const parsed = parseHintsTxt(`
      # Personal categorization hints
      Costco => Groceries [bulk, household]
      statement:/AMZN MKTP/i -> Shopping
      notes:🧾 => Shopping [receipt]
      account:=Chase Checking => Utilities
      invalid line without separator
    `);

    expect(parsed.rules).toHaveLength(4);
    expect(parsed.errors).toHaveLength(1);
    expect(parsed.rules[0]).toMatchObject({
      matchField: "merchant",
      matchOperator: "contains",
      matchPattern: "Costco",
      targetCategoryName: "Groceries",
      addTags: ["bulk", "household"],
    });
    expect(parsed.rules[1]).toMatchObject({
      matchField: "original_statement",
      matchOperator: "regex",
      matchPattern: "AMZN MKTP",
      targetCategoryName: "Shopping",
    });
    expect(parsed.rules[2]).toMatchObject({
      matchField: "notes",
      matchPattern: "🧾",
      addTags: ["receipt"],
    });
    expect(parsed.rules[3]).toMatchObject({
      matchField: "account",
      matchOperator: "equals",
      matchPattern: "Chase Checking",
    });
  });

  test("property: Transfer Guard ALWAYS blocks automatic cross-group flips and allows same-group or manual", () => {
    const typeArb = fc.constantFrom<CategoryPurpose>(
      "income",
      "expense",
      "transfer",
      "debt payment",
      "investment",
    );

    fc.assert(
      fc.property(typeArb, typeArb, (fromType, toType) => {
        const autoResult = applyTransferGuard(fromType, toType);
        if (fromType === toType) {
          expect(autoResult.allowed).toBe(true);
        } else {
          expect(autoResult.allowed).toBe(false);
          if (!autoResult.allowed) {
            expect(autoResult.reason).toBe("transfer_guard_cross_group_flip");
            expect(autoResult.fromType).toBe(fromType);
            expect(autoResult.toType).toBe(toType);
          }
        }

        const manualResult = applyTransferGuard(fromType, toType, {
          allowManualOverride: true,
        });
        expect(manualResult.allowed).toBe(true);
      }),
    );
  });
});
