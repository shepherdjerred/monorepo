import { describe, expect, test } from "vitest";
import { richTextToPlain } from "./rich-text-plain.ts";

describe("richTextToPlain", () => {
  test("converts paragraphs, italics, links, breaks, and pre blocks back to HN markup", () => {
    const out = richTextToPlain([
      {
        type: "paragraph",
        children: [
          { type: "text", value: "Hello " },
          { type: "italic", children: [{ type: "text", value: "world" }] },
          { type: "text", value: " see " },
          { type: "link", href: "https://example.com", label: "example.com" },
        ],
      },
      { type: "pre", value: "const x = 1;\nreturn x;" },
    ]);
    expect(out).toBe(
      "Hello *world* see https://example.com\n\n  const x = 1;\n  return x;",
    );
  });
});
