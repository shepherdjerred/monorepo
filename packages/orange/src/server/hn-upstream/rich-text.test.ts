import { describe, expect, test } from "vitest";
import type { RichTextInline } from "@shepherdjerred/orange/shared/types.ts";
import { parseHnHtmlToBlocks } from "./rich-text.ts";

function mergeAdjacentText(nodes: readonly RichTextInline[]): RichTextInline[] {
  const merged: RichTextInline[] = [];
  for (const node of nodes) {
    const prev = merged.at(-1);
    if (node.type === "text" && prev?.type === "text") {
      merged[merged.length - 1] = {
        type: "text",
        value: prev.value + node.value,
      };
    } else {
      merged.push(node);
    }
  }
  return merged;
}

describe("parseHnHtmlToBlocks", () => {
  test("returns empty array for empty, whitespace, null, or undefined input", () => {
    expect(parseHnHtmlToBlocks(null)).toEqual([]);
    expect(parseHnHtmlToBlocks(undefined)).toEqual([]);
    expect(parseHnHtmlToBlocks("")).toEqual([]);
    expect(parseHnHtmlToBlocks("   \n\t  ")).toEqual([]);
  });

  test("parses paragraphs, italics, bold, inline code, and line breaks", () => {
    const html =
      "<p>First <i>italic</i> and <em>em</em> with <b>bold</b> and <strong>strong</strong>.</p>" +
      "<p>Inline <code>cargo check</code><br>Next line &amp; &#x27;quoted&#x27;.</p>";

    const blocks = parseHnHtmlToBlocks(html);
    expect(blocks.length).toBe(2);
    expect(blocks[0]).toEqual({
      type: "paragraph",
      children: [
        { type: "text", value: "First " },
        { type: "italic", children: [{ type: "text", value: "italic" }] },
        { type: "text", value: " and " },
        { type: "italic", children: [{ type: "text", value: "em" }] },
        { type: "text", value: " with " },
        { type: "bold", children: [{ type: "text", value: "bold" }] },
        { type: "text", value: " and " },
        { type: "bold", children: [{ type: "text", value: "strong" }] },
        { type: "text", value: "." },
      ],
    });
    const second = blocks[1];
    expect(second?.type).toBe("paragraph");
    if (second?.type === "paragraph") {
      expect(mergeAdjacentText(second.children)).toEqual([
        { type: "text", value: "Inline " },
        { type: "code", value: "cargo check" },
        { type: "br" },
        { type: "text", value: "Next line & 'quoted'." },
      ]);
    }
  });

  test("parses http and https links and falls back to href when label is empty", () => {
    const html =
      '<p>See <a href="https://sqlite.org/wal2.html" rel="nofollow">SQLite WAL2</a> ' +
      'and <a href="http://example.com/a?x=1&amp;y=2"></a></p>';

    const blocks = parseHnHtmlToBlocks(html);
    expect(blocks).toEqual([
      {
        type: "paragraph",
        children: [
          { type: "text", value: "See " },
          {
            type: "link",
            href: "https://sqlite.org/wal2.html",
            label: "SQLite WAL2",
          },
          { type: "text", value: " and " },
          {
            type: "link",
            href: "http://example.com/a?x=1&y=2",
            label: "http://example.com/a?x=1&y=2",
          },
        ],
      },
    ]);
  });

  test("parses preformatted code blocks and trims outer blank newlines", () => {
    const html =
      "<p>Example:</p><pre><code>\n  fn main() {\n    println!(&quot;hi&quot;);\n  }\n</code></pre><p>Done.</p>";

    const blocks = parseHnHtmlToBlocks(html);
    expect(blocks).toEqual([
      {
        type: "paragraph",
        children: [{ type: "text", value: "Example:" }],
      },
      {
        type: "pre",
        value: '  fn main() {\n    println!("hi");\n  }',
      },
      {
        type: "paragraph",
        children: [{ type: "text", value: "Done." }],
      },
    ]);
  });

  test("strips script, style, iframe, svg, and unsafe URL schemes completely", () => {
    const jsScheme = ["java", "script:"].join("");
    const xssPayload =
      '<p>Hello<script>alert("xss")</script>' +
      "<style>body{display:none}</style>" +
      '<iframe src="https://evil.example">frame text</iframe>' +
      '<svg onload="alert(1)"><text>svg</text></svg>' +
      '<img src="x" onerror="alert(2)">' +
      `<a href="${jsScheme}alert(3)">bad js link</a>` +
      '<a href="data:text/html,<script>alert(4)</script>">bad data link</a>' +
      " world</p>";

    const blocks = parseHnHtmlToBlocks(xssPayload);
    const serialized = JSON.stringify(blocks);

    expect(serialized).not.toContain("alert(");
    expect(serialized).not.toContain(jsScheme);
    expect(serialized).not.toContain("data:text/html");
    expect(serialized).not.toContain("onerror");
    expect(serialized).not.toContain("display:none");
    expect(serialized).not.toContain("frame text");
    expect(serialized).not.toContain('"type":"link"');
    expect(blocks).toEqual([
      {
        type: "paragraph",
        children: [
          { type: "text", value: "Hello" },
          { type: "text", value: "bad js link" },
          { type: "text", value: "bad data link" },
          { type: "text", value: " world" },
        ],
      },
    ]);
  });

  test("handles nested blocked subtrees without leaking trailing blocked text", () => {
    const html = "<p>Before<svg><script>inner</script>outer</svg>After</p>";
    expect(parseHnHtmlToBlocks(html)).toEqual([
      {
        type: "paragraph",
        children: [
          { type: "text", value: "Before" },
          { type: "text", value: "After" },
        ],
      },
    ]);
  });
});
