import { expect, test } from "vitest";
import { parseRenovateLookupInventory } from "./ranking-report.ts";

const reason =
  "Renovate did not return an inventory for the cloned repository.";
const rateLimit = {
  msg: "Host error",
  packageName: "private-package",
  err: {
    response: { statusCode: 429, body: "private-response" },
    options: { headers: { authorization: "private-header" } },
  },
};

test.each([
  { repositories: {}, problems: [rateLimit] },
  { repositories: { repo: { packageFiles: {}, problems: [null, rateLimit] } } },
])(
  "rejects a rate-limited inventory without revealing request details",
  (report) => {
    const message = `${reason} An upstream service rate-limited the lookup (HTTP 429).`;
    expect(() => parseRenovateLookupInventory(report, {}, new Date(0))).toThrow(
      expect.objectContaining({
        name: "MissingInventoryError",
        message,
        reason: message,
      }),
    );
  },
);

test("does not infer a rate limit from text in a problem", () => {
  const report = { repositories: {}, problems: [{ msg: "private path 429" }] };
  expect(() => parseRenovateLookupInventory(report, {}, new Date(0))).toThrow(
    expect.objectContaining({
      name: "MissingInventoryError",
      message: reason,
      reason,
    }),
  );
});
