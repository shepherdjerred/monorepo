import { describe, expect, test } from "vitest";
import { retryRead } from "#src/lib/query/retry-read.ts";

function failure(httpStatus: number, accessRefusal: string | null = null) {
  return { data: { httpStatus, accessRefusal } };
}

describe("retryRead", () => {
  const retry = retryRead(3);

  test.each([
    failure(403, "no_shared_server"),
    failure(403, "feature_disabled"),
    failure(404),
    failure(401),
  ])("shows an answer at once: %o", (error) => {
    expect(retry(0, error)).toBe(false);
  });

  test("tries a fault or unreachable servers up to the limit", () => {
    for (const error of [
      failure(500),
      failure(503),
      failure(503, "servers_unavailable"),
      new Error("offline"),
    ]) {
      expect([0, 1, 2, 3].map((count) => retry(count, error))).toEqual([
        true,
        true,
        true,
        false,
      ]);
    }
  });
});
