import { describe, expect, test } from "vitest";
import { parsePreflightArgs } from "./posthog-catchup-cli.ts";

const runId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const start = "2026-12-06T00:00:00Z";
const end = "2026-12-07T00:00:00Z";
describe("PostHog catch-up preflight arguments", () => {
  test("requires an explicit run id and fixed UTC bounds", () => {
    expect(
      parsePreflightArgs(["--run-id", runId, "--start", start, "--end", end]),
    ).toEqual({
      runId,
      range: { start, end },
      projectId: 549_883,
    });
    for (const args of [
      [],
      ["--run-id", runId],
      ["--run-id", "not-a-uuid", "--start", start, "--end", end],
      ["--run-id", runId, "--start", end, "--end", start],
      ["--run-id", runId, "--start", start, "--end", end, "--apply", "yes"],
      ["--run-id", runId, "--start", start, "--start", start, "--end", end],
      [
        "--run-id",
        runId,
        "--start",
        start,
        "--end",
        end,
        "--project-id",
        "1e3",
      ],
    ]) {
      expect(() => parsePreflightArgs(args)).toThrow();
    }
  });
});
