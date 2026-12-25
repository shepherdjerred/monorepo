import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MarkdownRenderer } from "./markdown-renderer.tsx";

function render(body: string) {
  return renderToStaticMarkup(<MarkdownRenderer body={body} />);
}
/** The address of every link in the rendered page. */
function links(body: string) {
  return [...render(body).matchAll(/href="([^"]*)"/gu)].map(
    (match) => match[1],
  );
}

describe("references in rendered markdown", () => {
  it("links references inside prose, emphasis, lists and tables", () => {
    expect(
      links("AI-1 **SJ-2**\n\n- FM-3\n\n| a |\n| - |\n| (AI-4) |"),
    ).toEqual(["/issues/AI-1", "/issues/SJ-2", "/forum/FM-3", "/issues/AI-4"]);
  });

  it("opens other sites in a new tab and Tracker's pages in place", () => {
    expect(render("AI-1")).toBe(
      '<p><a href="/issues/AI-1" rel="noreferrer">AI-1</a></p>',
    );
    expect(render("PR #12")).toBe(
      '<p><a href="https://github.com/shepherdjerred/monorepo/pull/12" rel="noreferrer" target="_blank">PR #12</a></p>',
    );
  });

  it("adds no link inside code, links or URLs", () => {
    expect(links("`AI-1`\n\n```\nAI-2\n```\n\n    AI-3")).toEqual([]);
    expect(links("[AI-1 **AI-2**](https://x.test/a)")).toEqual([
      "https://x.test/a",
    ]);
    expect(links("[AI-1][ref]\n\n[ref]: https://x.test/b")).toEqual([
      "https://x.test/b",
    ]);
    expect(
      links("https://x.test/issues/AI-1?q=AI-2 <https://x.test/AI-3>"),
    ).toEqual(["https://x.test/issues/AI-1?q=AI-2", "https://x.test/AI-3"]);
  });

  it("leaves other standards, versions, paths and bare numbers as text", () => {
    const body = "UTF-8 SHA-256 AI-2.1 docs/AI-2.md XAI-2 ai-2 #12";
    expect(render(body)).toBe(`<p>${body}</p>`);
  });

  it("leaves a reference as text until a page shows that one item", () => {
    expect(render("MB-7 landed AI-1, then MT-3")).toBe(
      '<p>MB-7 landed <a href="/issues/AI-1" rel="noreferrer">AI-1</a>, then MT-3</p>',
    );
  });

  it("does not link another repository's pull request", () => {
    expect(links("`oven-sh/bun` PR #12")).toEqual([]);
    expect(links("[Bun](https://github.com/oven-sh/bun) PR #12")).toEqual([
      "https://github.com/oven-sh/bun",
    ]);
  });

  it("adds no HTML and no unsafe address from the text around a reference", () => {
    const html = render(
      'AI-1"onmouseover="x <img src=x onerror=alert(1)> [AI-2](javascript:alert(1)) javascript:AI-3',
    );
    expect(html).not.toContain("<img");
    expect(html).not.toMatch(/href="javascript/iu);
    expect(html).toContain('<a href="/issues/AI-1"');
    expect(html).toContain('<a href="/issues/AI-3"');
  });
});
