import { describe, expect, test } from "vitest";
import { normalizeSentryEventPayload } from "#domain/envelope-normalize.ts";
import {
  InvalidSourceMapError,
  originalPositionFor,
  parseSourceMapV3,
  symbolicateEvent,
} from "#domain/source-map.ts";

// Generated line 1, col 0 -> sources[0] ("src/app.ts"), orig line 2 (1-based: 3), orig col 4 (1-based: 5), names[0] ("handleClick")
// VLQ: genCol=0 (A), sourceIdx=0 (A), origLine=2 (E), origCol=4 (I), nameIdx=0 (A) => "AAEIA"
// Second segment on line 1: genCol=+10 (U), sourceIdx=+0 (A), origLine=+1 (C), origCol=+2 (E), nameIdx=+1 (C) => "UACEC"
const SAMPLE_MAP = JSON.stringify({
  version: 3,
  sources: ["src/app.ts"],
  sourcesContent: [
    [
      "export function init() {",
      "  const ready = true;",
      "  function handleClick() {",
      "    throw new Error('boom');",
      "  }",
      "  return handleClick;",
      "}",
    ].join("\n"),
  ],
  names: ["handleClick", "throwBoom"],
  mappings: "AAEIA,UACEC",
});

describe("source-map domain", () => {
  test("decodes VLQ mappings and resolves original position with context lines", () => {
    const parsed = parseSourceMapV3(SAMPLE_MAP);
    const first = originalPositionFor(parsed, 1, 1);
    expect(first).toEqual({
      source: "src/app.ts",
      line: 3,
      column: 5,
      name: "handleClick",
      preContext: ["export function init() {", "  const ready = true;"],
      contextLine: "  function handleClick() {",
      postContext: [
        "    throw new Error('boom');",
        "  }",
        "  return handleClick;",
      ],
    });

    const second = originalPositionFor(parsed, 1, 12);
    expect(second?.source).toBe("src/app.ts");
    expect(second?.line).toBe(4);
    expect(second?.column).toBe(7);
    expect(second?.name).toBe("throwBoom");
    expect(second?.contextLine).toBe("    throw new Error('boom');");
  });

  test("symbolicates browser stack frames matching full URL or normalized asset path", () => {
    const event = normalizeSentryEventPayload({
      event_id: "evt-sm-1",
      release: "web@1.2.3",
      exception: {
        values: [
          {
            type: "TypeError",
            value: "Cannot read properties of undefined",
            stacktrace: {
              frames: [
                {
                  filename: "https://example.sjer.red/assets/index-abc.js",
                  abs_path: "https://example.sjer.red/assets/index-abc.js",
                  function: "t",
                  lineno: 1,
                  colno: 12,
                  in_app: true,
                },
              ],
            },
          },
        ],
      },
    });

    const symbolicated = symbolicateEvent(event, [
      { fileUrl: "~/assets/index-abc.js", mapJson: SAMPLE_MAP },
    ]);
    const frame = symbolicated.exceptions[0]?.frames[0];
    expect(frame?.filename).toBe("src/app.ts");
    expect(frame?.lineno).toBe(4);
    expect(frame?.colno).toBe(7);
    expect(frame?.function).toBe("throwBoom");
    expect(frame?.contextLine).toBe("    throw new Error('boom');");
  });

  test("rejects invalid source map payloads", () => {
    expect(() => parseSourceMapV3("not json")).toThrow(InvalidSourceMapError);
    expect(() =>
      parseSourceMapV3(
        JSON.stringify({ version: 2, sources: [], mappings: "" }),
      ),
    ).toThrow(InvalidSourceMapError);
  });
});
