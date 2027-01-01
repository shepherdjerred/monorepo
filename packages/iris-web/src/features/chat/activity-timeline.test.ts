import type {
  MessagePart,
  ReasoningPart,
  ToolPart,
} from "@shepherdjerred/iris-protocol/messages";
import { describe, expect, test } from "vitest";
import {
  countUnresolvedFailedToolParts,
  extractThoughtHeadline,
  formatActivitySummary,
  formatLiveActivityLabel,
  partitionMessageParts,
} from "#src/features/chat/format/activity-format.ts";
import {
  formatActivityDuration,
  normalizeToolDisplayName,
  sanitizeToolOutputPreview,
} from "#src/features/chat/format/tool-format.ts";
import { formatToolLabel } from "#src/features/chat/inspector/tool-disclosure.tsx";

function makeReasoning(
  partId: string,
  text: string,
  state: "streaming" | "done" = "done",
): ReasoningPart {
  return { type: "reasoning", partId, text, state };
}

function makeTool(partId: string, overrides: Partial<ToolPart> = {}): ToolPart {
  return {
    type: "tool",
    partId,
    toolCallId: `call-${partId}`,
    toolName: "bash",
    summary: "Check cluster status",
    state: "output_available",
    truncatedBytes: 0,
    ...overrides,
  };
}

describe("partitionMessageParts", () => {
  test("groups consecutive reasoning, tool, and step_start parts together", () => {
    const parts: readonly MessagePart[] = [
      { type: "step_start", partId: "s1", stepIndex: 0 },
      makeReasoning("r1", "**Inspecting pods**\nChecking namespaces"),
      makeTool("t1", { durationMs: 1200 }),
      { type: "step_start", partId: "s2", stepIndex: 1 },
      makeTool("t2", { toolName: "web_search", summary: "Search docs" }),
      {
        type: "text",
        partId: "txt1",
        text: "All pods are healthy.",
        state: "done",
      },
    ];

    const segments = partitionMessageParts(parts);
    expect(segments).toHaveLength(2);
    expect(segments[0]).toMatchObject({
      kind: "activity",
      key: "activity-r1",
    });
    if (segments[0]?.kind === "activity") {
      expect(segments[0].parts.map((p) => p.partId)).toEqual([
        "r1",
        "t1",
        "t2",
      ]);
    }
    expect(segments[1]).toMatchObject({
      kind: "content",
      key: "txt1",
    });
  });

  test("splits activity groups around visible content while ignoring whitespace text and source_url", () => {
    const parts: readonly MessagePart[] = [
      makeReasoning("r1", "First thought"),
      { type: "text", partId: "blank", text: "   \n ", state: "done" },
      makeTool("t1"),
      { type: "source_url", partId: "src1", url: "https://example.com" },
      { type: "text", partId: "txt1", text: "Interim answer", state: "done" },
      makeTool("t2"),
      {
        type: "file",
        partId: "f1",
        name: "chart.png",
        mediaType: "image/png",
        blobRef: "attachments/chart.png",
        sizeBytes: 2048,
      },
    ];

    const segments = partitionMessageParts(parts);
    expect(segments.map((s) => s.kind)).toEqual([
      "activity",
      "content",
      "activity",
      "content",
    ]);
    if (segments[0]?.kind === "activity") {
      expect(segments[0].parts).toHaveLength(2);
    }
    if (segments[2]?.kind === "activity") {
      expect(segments[2].parts).toHaveLength(1);
    }
  });

  test("drops completed empty reasoning and standalone step_start parts", () => {
    const parts: readonly MessagePart[] = [
      { type: "step_start", partId: "s1", stepIndex: 0 },
      makeReasoning("r-empty", "   ", "done"),
      { type: "text", partId: "txt1", text: "Direct answer", state: "done" },
    ];

    const segments = partitionMessageParts(parts);
    expect(segments).toHaveLength(1);
    expect(segments[0]?.kind).toBe("content");
  });
});

describe("activity summary and live label formatting", () => {
  test("formats single reasoning with headline as Thought process", () => {
    const r = makeReasoning("r1", "**Planning migration**\nDetails here");
    expect(extractThoughtHeadline(r.text)).toBe("Planning migration");
    expect(formatActivitySummary([r], 4200)).toBe(
      "Thought process · Planning migration",
    );
  });

  test("formats single reasoning without headline", () => {
    const r = makeReasoning("r1", "ok");
    expect(formatActivitySummary([r])).toBe("Thought process");
  });

  test("formats multi-step activity with duration and step count", () => {
    const parts = [
      makeReasoning("r1", "**Analyzing logs**"),
      makeTool("t1", { durationMs: 4200 }),
      makeTool("t2", { durationMs: 10_000 }),
    ];
    expect(formatActivitySummary(parts, 14_200)).toBe(
      "Worked for 14s · 3 steps",
    );
    expect(formatActivitySummary([makeTool("t1")], null)).toBe(
      "Worked · 1 step",
    );
  });

  test("formats whole-second and minute durations cleanly", () => {
    expect(formatActivityDuration(14_800)).toBe("15s");
    expect(formatActivityDuration(400)).toBe("1s");
    expect(formatActivityDuration(0)).toBe("0s");
    expect(formatActivityDuration(60_000)).toBe("1m");
    expect(formatActivityDuration(65_000)).toBe("1m 5s");
    expect(formatActivityDuration(74_400)).toBe("1m 14s");
  });

  test("formats live label from running tool, approval, or latest reasoning", () => {
    expect(
      formatLiveActivityLabel([
        makeReasoning("r1", "**Checking calendar**"),
        makeTool("t1", {
          state: "input_available",
          summary: "Query calendar events",
        }),
      ]),
    ).toBe("Query calendar events…");

    expect(
      formatLiveActivityLabel([
        makeTool("t1", {
          state: "approval_requested",
          summary: "Restart production pod",
        }),
      ]),
    ).toBe("Waiting for approval: Restart production pod");

    expect(
      formatLiveActivityLabel([
        makeReasoning("r1", "**Drafting SQL query**", "streaming"),
      ]),
    ).toBe("Thinking · Drafting SQL query");
  });

  test("normalizes legacy server:GOOGLE_SEARCH_WEB tool labels while preserving queries and friendly summaries", () => {
    expect(normalizeToolDisplayName("server:GOOGLE_SEARCH_WEB")).toBe(
      "Web search",
    );
    expect(
      normalizeToolDisplayName("server:GOOGLE_SEARCH_WEB: weather forecast"),
    ).toBe("Web search: weather forecast");
    expect(normalizeToolDisplayName("Ran server:GOOGLE_SEARCH_WEB")).toBe(
      "Web search",
    );
    expect(normalizeToolDisplayName("web_search: react 19")).toBe(
      "Web search: react 19",
    );
    expect(normalizeToolDisplayName("Search docs")).toBe("Search docs");

    const googleTool = makeTool("g1", {
      toolName: "server:GOOGLE_SEARCH_WEB",
      summary: "server:GOOGLE_SEARCH_WEB",
      durationMs: 2000,
    });
    expect(formatToolLabel(googleTool, false, false, 0)).toBe(
      "Web search (2s)",
    );
    expect(
      formatLiveActivityLabel([
        makeTool("g2", {
          toolName: "server:GOOGLE_SEARCH_WEB",
          summary: "server:GOOGLE_SEARCH_WEB: copilot pcs",
          state: "input_available",
        }),
      ]),
    ).toBe("Web search: copilot pcs…");
  });

  test("sanitizes historical Gemini search_suggestions JSON previews containing raw <style> HTML/CSS", () => {
    const withQueries = JSON.stringify({
      search_suggestions:
        "<style>.container{display:flex;color:#fff}</style><div><a>Weather forecast</a></div>",
      web_search_queries: ["weather forecast", "weekly forecast"],
      grounding_chunks: [{ uri: "https://example.com/1" }],
    });
    const sanitizedQueries = sanitizeToolOutputPreview(withQueries);
    expect(sanitizedQueries).toBe(
      "Searched: weather forecast · weekly forecast (1 source)",
    );
    expect(sanitizedQueries).not.toContain("<style");

    const htmlOnly = JSON.stringify({
      search_suggestions: {
        rendered_content:
          "<style>.chip{background:#000}</style><div class='chip'>Copilot PC deadline</div>",
      },
    });
    const sanitizedHtml = sanitizeToolOutputPreview(htmlOnly);
    expect(sanitizedHtml).toBe("Search suggestions: Copilot PC deadline");
    expect(sanitizedHtml).not.toContain("<style");

    const truncatedCss =
      '{"search_suggestions":"<style>.container{align-items:center;display:flex';
    const sanitizedTruncated = sanitizeToolOutputPreview(truncatedCss);
    expect(sanitizedTruncated).toBe(
      "Web search completed (search suggestions HTML omitted).",
    );
    expect(sanitizedTruncated).not.toContain("<style");

    const regularJson = '{"ok":true,"count":3}';
    expect(sanitizeToolOutputPreview(regularJson)).toBe(regularJson);
  });

  test("ignores earlier tool failures once a subsequent tool step succeeds", () => {
    expect(
      countUnresolvedFailedToolParts([
        makeTool("t1", { state: "output_error" }),
        makeTool("t2", { state: "output_available" }),
        makeTool("t3", { state: "output_available" }),
      ]),
    ).toBe(0);

    expect(
      countUnresolvedFailedToolParts([
        makeTool("t1", { state: "output_available" }),
        makeTool("t2", { state: "output_error" }),
      ]),
    ).toBe(1);

    expect(
      countUnresolvedFailedToolParts(
        [makeTool("t1", { state: "output_error" })],
        true,
      ),
    ).toBe(0);
  });
});
