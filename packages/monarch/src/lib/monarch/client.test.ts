import { describe, expect, test } from "vitest";
import { assertCategoryApplied } from "./client.ts";
import type { UpdateTransactionResponse } from "./api.ts";

function makeUpdateResponse(
  transactionId: string,
  categoryId: string,
): UpdateTransactionResponse {
  return {
    updateTransaction: {
      transaction: {
        id: transactionId,
        amount: -25,
        category: { id: categoryId },
        merchant: { id: "merch-1", name: "Test Merchant" },
        needsReview: false,
      },
      errors: null,
    },
  };
}

describe("assertCategoryApplied", () => {
  test("passes when the returned category matches the expected category", () => {
    const response = makeUpdateResponse("txn-1", "cat-expected");
    expect(() => assertCategoryApplied(response, "cat-expected")).not.toThrow();
  });

  test("throws when the returned category does not match the expected category", () => {
    const response = makeUpdateResponse("txn-1", "cat-actual");
    expect(() => assertCategoryApplied(response, "cat-expected")).toThrow(
      /Category update failed for txn-1: expected cat-expected, got cat-actual/,
    );
  });
});
