import { describe, expect, it } from "vitest";
import {
  computeSnapshotDiff,
  parseAiAriaSnapshot,
  truncateSnapshotText,
} from "#engine/snapshot.ts";

const SAMPLE_ARIA = `- main [ref=e2]:
  - heading "Welcome" [level=1] [ref=e3]
  - paragraph [ref=e4]: Static body copy that is not interactive
  - textbox "Email" [ref=e5]
  - checkbox "Remember me" [checked=false] [ref=e6]
  - button "Submit" [disabled] [ref=e7]
  - link "Docs" [ref=e8]:
    - /url: https://docs.example.com`;

describe("parseAiAriaSnapshot", () => {
  it("filters interactive controls cleanly in compact mode", () => {
    const parsed = parseAiAriaSnapshot(SAMPLE_ARIA, { interactive: true });
    expect(parsed.nodes.map((n) => n.ref)).toEqual([
      "e3",
      "e5",
      "e6",
      "e7",
      "e8",
    ]);
    expect(parsed.nodes.find((n) => n.ref === "e7")?.disabled).toBe(true);
    expect(parsed.nodes.find((n) => n.ref === "e6")?.checked).toBe(false);
    expect(parsed.nodes.find((n) => n.ref === "e8")?.url).toBe(
      "https://docs.example.com",
    );
    expect(parsed.compactText).toContain('e5 textbox "Email"');
    expect(parsed.compactText).toContain('e7 button "Submit" [disabled]');
    expect(parsed.compactText).not.toContain("Static body copy");
  });

  it("preserves full tree when interactive=false", () => {
    const parsed = parseAiAriaSnapshot(SAMPLE_ARIA, { interactive: false });
    expect(parsed.nodes.some((n) => n.ref === "e4")).toBe(true);
    expect(parsed.compactText).toContain("Static body copy");
  });
});

describe("computeSnapshotDiff", () => {
  it("reports no changes when snapshots match", () => {
    const diff = computeSnapshotDiff(
      'e1 button "A"\ne2 button "B"',
      'e1 button "A"\ne2 button "B"',
    );
    expect(diff.isDiff).toBe(true);
    expect(diff.text).toContain("no changes");
  });

  it("emits compact +/- delta when only one line changes", () => {
    const prev = Array.from(
      { length: 12 },
      (_, i) => `e${String(i)} link "Item ${String(i)}"`,
    ).join("\n");
    const curr = prev.replace('e5 link "Item 5"', 'e5 link "Item 5 (Updated)"');
    const diff = computeSnapshotDiff(prev, curr);
    expect(diff.isDiff).toBe(true);
    expect(diff.text).toContain('- e5 link "Item 5"');
    expect(diff.text).toContain('+ e5 link "Item 5 (Updated)"');
    expect(diff.text.length).toBeLessThan(curr.length / 2);
  });
});

describe("truncateSnapshotText", () => {
  it("truncates cleanly with hint when over maxChars", () => {
    const res = truncateSnapshotText("a".repeat(200), 50);
    expect(res.truncated).toBe(true);
    expect(res.text).toContain("truncated 150 chars");
  });
});
