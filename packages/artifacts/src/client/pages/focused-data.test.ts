import { describe, expect, it } from "vitest";
import { shortLabelFor } from "./focused-data.ts";
import { displayBoardTitle } from "./inbox-table.tsx";

describe("shortLabelFor", () => {
  it("extracts leading option letter prefixes separated by dot, colon, or dash", () => {
    expect(shortLabelFor("A · Flush bottom bar", 0)).toBe("A");
    expect(shortLabelFor("b: Compact sidebar", 1)).toBe("B");
    expect(shortLabelFor("C - Minimal layout", 2)).toBe("C");
    expect(shortLabelFor("D — Card dock", 3)).toBe("D");
  });

  it("extracts named Concept / Option / Direction / Variant labels", () => {
    expect(shortLabelFor("Concept A — Warm Editorial", 0)).toBe("A");
    expect(shortLabelFor("Option B", 1)).toBe("B");
    expect(shortLabelFor("Direction 2: Dark", 2)).toBe("2");
    expect(shortLabelFor("Variant C", 3)).toBe("C");
    expect(shortLabelFor("Take D", 4)).toBe("D");
  });

  it("handles standalone short labels and falls back to 1-based index", () => {
    expect(shortLabelFor("A", 4)).toBe("A");
    expect(shortLabelFor("12", 0)).toBe("12");
    expect(shortLabelFor("Architecture Diagram", 0)).toBe("1");
    expect(shortLabelFor("Weekly Experiment Review", 2)).toBe("3");
  });
});

describe("displayBoardTitle", () => {
  it("humanizes legacy kebab-case slugs stored verbatim as titles", () => {
    expect(
      displayBoardTitle("artifacts-ui-ux-pass", "artifacts-ui-ux-pass"),
    ).toBe("Artifacts UI UX Pass");
    expect(displayBoardTitle("ci-pr-6595-report", "ci-pr-6595-report")).toBe(
      "CI PR 6595 Report",
    );
    expect(displayBoardTitle("tsmc-ssd-audit", "tsmc-ssd-audit")).toBe(
      "TSMC SSD Audit",
    );
  });

  it("preserves explicit human-readable board titles untouched", () => {
    expect(
      displayBoardTitle("Artifacts UI/UX Polish", "artifacts-ui-ux-pass"),
    ).toBe("Artifacts UI/UX Polish");
    expect(displayBoardTitle("concepts", "concepts")).toBe("concepts");
  });
});
