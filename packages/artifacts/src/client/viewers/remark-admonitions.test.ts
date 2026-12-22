import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkDirective from "remark-directive";
import remarkGfm from "remark-gfm";
import { describe, expect, it } from "vitest";
import { remarkAdmonitions } from "./remark-admonitions.ts";

function renderMarkdown(markdown: string): string {
  return renderToStaticMarkup(
    createElement(
      ReactMarkdown,
      {
        remarkPlugins: [remarkGfm, remarkDirective, remarkAdmonitions],
      },
      markdown,
    ),
  );
}

describe("remarkAdmonitions", () => {
  it.each([
    ["NOTE", "note", "Note"],
    ["TIP", "tip", "Tip"],
    ["IMPORTANT", "important", "Important"],
    ["WARNING", "warning", "Warning"],
    ["CAUTION", "caution", "Caution"],
  ])(
    "transforms GitHub alert > [!%s]",
    (marker, expectedKind, expectedTitle) => {
      const html = renderMarkdown(
        `> [!${marker}]\n> First line with **bold**.\n>\n> Second paragraph.`,
      );
      expect(html).toContain(`<aside class="ar-callout"`);
      expect(html).toContain(`data-callout="${expectedKind}"`);
      expect(html).toContain(`data-callout-title="${expectedTitle}"`);
      expect(html).toContain("<strong>bold</strong>");
      expect(html).toContain("Second paragraph.");
      expect(html).not.toContain(`[!${marker}]`);
    },
  );

  it("supports lowercase markers and custom titles on GitHub alerts", () => {
    const html = renderMarkdown(
      "> [!warning] Destructive Migration\n> Drops legacy proof tables.",
    );
    expect(html).toContain(`data-callout="warning"`);
    expect(html).toContain(`data-callout-title="Destructive Migration"`);
    expect(html).toContain("Drops legacy proof tables.");
  });

  it("leaves ordinary blockquotes untouched", () => {
    const html = renderMarkdown("> Plain quotation without alert tag.");
    expect(html).toContain("<blockquote>");
    expect(html).not.toContain("ar-callout");
    expect(html).toContain("Plain quotation without alert tag.");
  });

  it("transforms ::: container directives including danger alias and custom labels", () => {
    const html = renderMarkdown(
      ":::danger[Production Cutoff]\nDo not run during peak load.\n:::",
    );
    expect(html).toContain(`data-callout="caution"`);
    expect(html).toContain(`data-callout-title="Production Cutoff"`);
    expect(html).toContain("Do not run during peak load.");
  });
});
