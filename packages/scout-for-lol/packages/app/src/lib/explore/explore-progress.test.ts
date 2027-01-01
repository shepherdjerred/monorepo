import { describe, expect, test } from "vitest";
import {
  ExploreTraceEntrySchema,
  type ExploreTraceEntry,
} from "@scout-for-lol/data";
import { progressLines } from "#src/lib/explore/explore-progress.ts";

function value(payload: unknown) {
  return payload === undefined
    ? null
    : { kind: "value", value: payload, byteLength: 10 };
}

function step(
  toolName: string,
  status: ExploreTraceEntry["status"],
  raw: { input?: unknown; output?: unknown } = {},
): ExploreTraceEntry {
  return ExploreTraceEntrySchema.parse({
    toolCallId: crypto.randomUUID(),
    toolName,
    message: `Running ${toolName}.`,
    status,
    durationMs: null,
    details: null,
    rawInput: value(raw.input),
    rawOutput: value(raw.output),
  });
}

describe("Explore progress", () => {
  test("says what finished and what is happening now", () => {
    expect(
      progressLines(
        [
          step("resolve_player", "succeeded", {
            input: { query: "RiverQuartz" },
            output: { candidates: [{}] },
          }),
          step("run_report_query", "succeeded"),
          step("run_report_query", "succeeded"),
          step("analyze_javascript", "running"),
        ],
        "Running analyze_javascript.",
      ),
    ).toEqual([
      { text: "Found RiverQuartz", state: "done" },
      { text: "Read the games", state: "done" },
      { text: "Working out the numbers", state: "now" },
    ]);
  });

  test("does not claim a player it could not find", () => {
    expect(
      progressLines(
        [
          step("resolve_player", "succeeded", {
            input: { query: "Nobody" },
            output: { candidates: [] },
          }),
        ],
        null,
      ),
    ).toEqual([{ text: "Couldn't find Nobody", state: "done" }]);
  });

  test("never shows a tool's name", () => {
    for (const trace of [[], [step("brand_new_tool", "running")]]) {
      const text = progressLines(trace, "Running brand_new_tool.")
        .map((line) => line.text)
        .join(" ");
      expect(text).not.toContain("brand_new_tool");
      expect(text).not.toBe("");
    }
  });

  test("leaves out a failed attempt and an unnamed finished step", () => {
    expect(
      progressLines(
        [
          step("run_report_query", "failed"),
          step("brand_new_tool", "succeeded"),
        ],
        "Writing the answer…",
      ),
    ).toEqual([{ text: "Writing the answer", state: "now" }]);
  });
});
