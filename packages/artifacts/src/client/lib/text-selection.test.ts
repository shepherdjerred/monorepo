import { describe, expect, test } from "vitest";
import { AnchorSchema } from "@shepherdjerred/artifacts/contract";
import {
  CONTEXT_LENGTH,
  MAX_QUOTE_LENGTH,
  buildTextAnchorPayload,
  findBestTextMatch,
  findTextMatches,
  mergeHighlightRects,
} from "./text-selection-match.ts";

describe("buildTextAnchorPayload", () => {
  test("extracts trimmed quote, bounded prefix/suffix, and rounded y", () => {
    const anchor = buildTextAnchorPayload({
      entryPath: "docs/plan.md",
      preText:
        "This is a long opening sentence with plenty of context before the selection: ",
      selectedText: "  deploy   carefully  ",
      postText:
        " after verifying every single migration check in staging and production.",
      y: 248.6,
    });
    expect(anchor).not.toBeNull();
    expect(AnchorSchema.safeParse(anchor).success).toBe(true);
    expect(anchor?.quote).toBe("deploy   carefully");
    expect(anchor?.prefix?.length).toBeLessThanOrEqual(CONTEXT_LENGTH);
    expect(anchor?.prefix?.endsWith("before the selection:")).toBe(true);
    expect(anchor?.suffix?.length).toBeLessThanOrEqual(CONTEXT_LENGTH);
    expect(anchor?.suffix?.startsWith("after verifying")).toBe(true);
    expect(anchor?.y).toBe(249);
  });

  test("returns null for empty or whitespace-only selections", () => {
    expect(
      buildTextAnchorPayload({
        entryPath: "plan.md",
        preText: "before",
        selectedText: "   \n\t  ",
        postText: "after",
      }),
    ).toBeNull();
  });

  test("truncates selections longer than MAX_QUOTE_LENGTH and keeps suffix valid", () => {
    const huge = `${"word ".repeat(500)}tail`;
    const anchor = buildTextAnchorPayload({
      entryPath: "plan.md",
      preText: "Start ",
      selectedText: huge,
      postText: " end.",
      y: -5,
    });
    expect(anchor).not.toBeNull();
    expect(AnchorSchema.safeParse(anchor).success).toBe(true);
    expect(anchor?.quote.length).toBeLessThanOrEqual(MAX_QUOTE_LENGTH);
    expect(anchor?.y).toBe(0);
    expect(anchor?.suffix?.length).toBeGreaterThan(0);
  });

  test("omits empty prefix and suffix at document boundaries", () => {
    const anchor = buildTextAnchorPayload({
      entryPath: "plan.md",
      preText: "",
      selectedText: "Only text",
      postText: "",
    });
    expect(anchor).toEqual({
      type: "text",
      path: "plan.md",
      quote: "Only text",
    });
    expect(AnchorSchema.safeParse(anchor).success).toBe(true);
  });
});

describe("findTextMatches and findBestTextMatch", () => {
  test("finds a unique exact quote", () => {
    const doc = "Alpha beta gamma delta.";
    const match = findBestTextMatch(doc, { quote: "beta gamma" });
    expect(match).not.toBeNull();
    expect(doc.slice(match?.start, match?.end)).toBe("beta gamma");
  });

  test("disambiguates repeated phrases using prefix and suffix context", () => {
    const doc = [
      "First section discusses Option A with low latency.",
      "Second section compares Option A against baseline.",
      "Third section adopts Option A for production.",
    ].join("\n");

    const second = findBestTextMatch(doc, {
      quote: "Option A",
      prefix: "Second section compares",
      suffix: "against baseline.",
    });
    expect(second).not.toBeNull();
    expect(second?.start).toBe(doc.indexOf("Option A against"));

    const third = findBestTextMatch(doc, {
      quote: "Option A",
      prefix: "Third section adopts",
      suffix: "for production.",
    });
    expect(third).not.toBeNull();
    expect(third?.start).toBe(doc.indexOf("Option A for"));
  });

  test("survives slight context edits after a document re-publish", () => {
    const republished = [
      "Intro paragraph mentions the cache policy briefly.",
      "Architecture notes explain why the cache policy prevents stale reads.",
    ].join("\n");

    // Prefix was lightly edited from "Design notes explain why" -> "Architecture notes explain why"
    const match = findBestTextMatch(republished, {
      quote: "the cache policy",
      prefix: "Design notes explain why",
      suffix: "prevents stale reads.",
    });
    expect(match).not.toBeNull();
    expect(match?.start).toBe(republished.indexOf("the cache policy prevents"));
  });

  test("matches quotes across newline and whitespace boundaries", () => {
    const doc = "Paragraph one ends here.\nParagraph two begins now.";
    const match = findBestTextMatch(doc, {
      quote: "ends here.   Paragraph two",
    });
    expect(match).not.toBeNull();
    expect(doc.slice(match?.start, match?.end)).toBe(
      "ends here.\nParagraph two",
    );
  });

  test("returns empty matches when quote is absent", () => {
    expect(
      findTextMatches("Nothing related here.", { quote: "missing phrase" }),
    ).toEqual([]);
  });
});

describe("mergeHighlightRects", () => {
  test("merges overlapping inline rects on the same line and drops empty rects", () => {
    const merged = mergeHighlightRects([
      { left: 10, top: 20, width: 0, height: 18 },
      { left: 100, top: 20, width: 60, height: 20 },
      { left: 155, top: 21, width: 45, height: 19 },
      { left: 110, top: 22, width: 30, height: 16 },
      { left: 100, top: 48, width: 80, height: 20 },
    ]);

    expect(merged).toEqual([
      { left: 100, top: 20, width: 100, height: 20 },
      { left: 100, top: 48, width: 80, height: 20 },
    ]);
  });

  test("keeps disjoint horizontal spans on the same line separate", () => {
    const merged = mergeHighlightRects([
      { left: 10, top: 20, width: 40, height: 18 },
      { left: 80, top: 20, width: 40, height: 18 },
    ]);
    expect(merged).toHaveLength(2);
  });
});
