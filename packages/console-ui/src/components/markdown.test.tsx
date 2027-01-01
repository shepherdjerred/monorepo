import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import {
  Markdown,
  safeMarkdownHref,
} from "@shepherdjerred/console-ui/components/markdown.tsx";

describe("safeMarkdownHref", () => {
  test("allows relative paths, hash anchors, and http/https URLs", () => {
    expect(safeMarkdownHref("/issues/AI-1")).toBe("/issues/AI-1");
    expect(safeMarkdownHref("#section")).toBe("#section");
    expect(safeMarkdownHref("https://example.com/a?b=1")).toBe(
      "https://example.com/a?b=1",
    );
    expect(safeMarkdownHref("http://localhost:3000/test")).toBe(
      "http://localhost:3000/test",
    );
  });

  test("rejects protocol-relative, unsafe, and invalid URLs", () => {
    expect(safeMarkdownHref(undefined)).toBeNull();
    expect(safeMarkdownHref("")).toBeNull();
    expect(safeMarkdownHref("//evil.example/path")).toBeNull();
    expect(safeMarkdownHref(["javascript", "alert(1)"].join(":"))).toBeNull();
    expect(
      safeMarkdownHref("data:text/html,<script>alert(1)</script>"),
    ).toBeNull();
    expect(safeMarkdownHref("not a url")).toBeNull();
  });
});

describe("Markdown", () => {
  test("renders GFM tables, links, and keyboard-focusable code blocks", () => {
    const html = renderToStaticMarkup(
      <Markdown>
        {[
          "| Key | Value |",
          "| --- | --- |",
          "| Status | **OK** |",
          "",
          "[Internal](/issues/AI-1) and [External](https://example.com)",
          "",
          "```ts",
          "const x = 1;",
          "```",
        ].join("\n")}
      </Markdown>,
    );
    expect(html).toContain("<table>");
    expect(html).toContain("<strong>OK</strong>");
    expect(html).toContain(
      '<a href="/issues/AI-1" rel="noreferrer">Internal</a>',
    );
    expect(html).toContain(
      '<a href="https://example.com/" rel="noreferrer" target="_blank">External</a>',
    );
    expect(html).toContain('<pre tabindex="0">');
  });

  test("strips unsafe link protocols to plain spans", () => {
    const unsafeHref = ["javascript", "alert(1)"].join(":");
    const html = renderToStaticMarkup(
      <Markdown>{`[Click](${unsafeHref})`}</Markdown>,
    );
    expect(html).toContain("<span>Click</span>");
    expect(html).not.toContain(unsafeHref);
  });

  test("renders emptyText fallback when content is blank", () => {
    const html = renderToStaticMarkup(
      <Markdown emptyText="Nothing here.">{"   \n  "}</Markdown>,
    );
    expect(html).toBe('<p class="ui-muted">Nothing here.</p>');
  });

  test("wraps in a div when className is provided and merges custom components", () => {
    const html = renderToStaticMarkup(
      <Markdown
        className="custom-md"
        components={{
          strong: ({ children }) => <b className="bold">{children}</b>,
        }}
      >
        {"**hello**"}
      </Markdown>,
    );
    expect(html).toBe(
      '<div class="custom-md"><p><b class="bold">hello</b></p></div>',
    );
  });
});
