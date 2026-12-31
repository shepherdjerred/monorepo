import { problemOf } from "@shepherdjerred/finance/client/trpc.ts";
import { TRPCClientError } from "@trpc/client";
import { expect, test } from "vitest";

test("a request that got no answer is explained in plain words", () => {
  const lost = TRPCClientError.from(new TypeError("Failed to fetch"));
  expect(problemOf(lost)).toBe(
    "Finance did not answer. Check your connection, then try again.",
  );
});

test("an answer from the server is shown as it was written", () => {
  expect(problemOf(new TRPCClientError("That amount is not money"))).toBe(
    "That amount is not money",
  );
});
