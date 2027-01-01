import { describe, expect, test } from "vitest";
import { formatIssueMarkdown, formatIssueTitle } from "./markdown.ts";
import type { TraceBundle } from "./schemas.ts";

const sampleTrace: TraceBundle = {
  version: 1,
  capturedAt: "2026-12-31T20:00:00.000Z",
  page: {
    url: "https://ts-mc.net/map",
    title: "The Storm Live Map",
    viewport: { width: 1440, height: 900 },
    devicePixelRatio: 2,
    scroll: { x: 0, y: 120 },
    userAgent: "Chrome/144",
    colorScheme: "dark",
    timezone: "America/Los_Angeles",
    capturedAt: "2026-12-31T20:00:00.000Z",
    clickedElement: {
      selector: '[data-testid="map-legend"]',
      tagName: "button",
      textSnippet: "Toggle biomes",
    },
  },
  console: [
    {
      timestamp: "2026-12-31T19:59:58.000Z",
      level: "error",
      message: "WebGL context lost",
    },
  ],
  network: [
    {
      id: "wr-1",
      timestamp: "2026-12-31T19:59:59.000Z",
      url: "https://ts-mc.net/api/tiles/1",
      method: "GET",
      statusCode: 503,
      type: "fetch",
      durationMs: 312,
      failed: true,
      responseSnippet: "Tile backend unavailable",
      source: "webRequest",
    },
  ],
};

describe("markdown formatter", () => {
  test("prefixes titles with site label unless already area-prefixed", () => {
    expect(
      formatIssueTitle("Legend overlaps sidebar", "https://ts-mc.net/"),
    ).toBe("The Storm: Legend overlaps sidebar");
    expect(
      formatIssueTitle("Storm LiveMap: Legend overlaps", "https://ts-mc.net/"),
    ).toBe("Storm LiveMap: Legend overlaps");
  });

  test("formats comment, pin notes, inline screenshot, page context, and diagnostics summary", () => {
    const md = formatIssueMarkdown({
      comment: "Legend breaks at 1440px.",
      annotations: [
        {
          id: "p1",
          type: "pin",
          number: 1,
          x: 0.3,
          y: 0.4,
          color: "#dc2626",
          note: "Label wraps onto two lines",
        },
      ],
      trace: sampleTrace,
      includePageContext: true,
      includeConsole: true,
      includeNetwork: true,
      screenshotAttachment: {
        filename: "screenshot.png",
        url: "/attachments/att-1/screenshot.png",
      },
      traceAttachment: {
        filename: "trace.json",
        url: "/attachments/att-2/trace.json",
      },
    });

    expect(md).toContain("Legend breaks at 1440px.");
    expect(md).toContain("1. Label wraps onto two lines");
    expect(md).toContain(
      "![Annotated screenshot](/attachments/att-1/screenshot.png)",
    );
    expect(md).toContain('[data-testid="map-legend"]');
    expect(md).toContain("[ERROR] WebGL context lost");
    expect(md).toContain("`GET 503` (312ms) https://ts-mc.net/api/tiles/1");
    expect(md).toContain("[trace.json](/attachments/att-2/trace.json)");
  });
});
