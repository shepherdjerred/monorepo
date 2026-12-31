import { expect, test } from "vitest";
import { RenovateScanAttemptSchema } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { MissingInventoryError } from "./ranking-diagnostics.ts";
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

const emptyRepo = { packageFiles: { bun: [] } };
const noDeps = {
  packageFiles: { bun: [{ packageFile: "private-file", deps: [] }] },
};

test.each([
  ["no-repository", {}, 0, 0],
  ["multiple-repositories", { first: emptyRepo, second: noDeps }, 2, 1],
  ["no-package-files", { local: emptyRepo }, 1, 0],
  ["no-dependencies", { local: noDeps }, 1, 1],
] as const)(
  "records safe diagnostics for %s",
  (kind, repositories, repositoryCount, packageFileCount) => {
    const baseSha = "a".repeat(40);
    const problems = [503, 403, 503, 999].map((statusCode) => ({
      err: { response: { statusCode, body: "private-body" } },
      msg: "private-path",
    }));
    const startedAt = new Date(0).toISOString();
    try {
      parseRenovateLookupInventory(
        { repositories, problems },
        {},
        new Date(0),
        { baseSha },
      );
      throw new Error("Expected an inventory failure");
    } catch (error) {
      if (!(error instanceof MissingInventoryError)) throw error;
      const attempt = RenovateScanAttemptSchema.parse({
        reason: error.reason,
        baseSha: error.baseSha,
        inventoryFailure: error.inventoryFailure,
        status: "failed",
        startedAt,
        finishedAt: startedAt,
      });
      expect(attempt.baseSha).toBe(baseSha);
      expect(attempt.inventoryFailure).toEqual({
        kind,
        repositoryCount,
        packageFileCount,
        problemCount: 4,
        httpStatuses: [403, 503],
      });
      expect(attempt.reason).toBe(
        `${reason} Upstream HTTP responses included 403, 503.`,
      );
      expect(JSON.stringify(error)).not.toContain("private-");
    }
  },
);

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
