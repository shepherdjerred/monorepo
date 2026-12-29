import "katex/dist/katex.min.css";

import { mountBrowserNode } from "@shepherdjerred/console-ui/testing/browser.ts";
import ReactMarkdown from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkMath from "remark-math";
import { expect, test } from "vitest";
import {
  computeThreadHighlights,
  extractSelectionAnchor,
} from "./text-selection.ts";

test("highlights new and old Markdown comments spanning inline KaTeX", async () => {
  const unmount = await mountBrowserNode(
    <article id="test-math-selection">
      <ReactMarkdown remarkPlugins={[remarkMath]} rehypePlugins={[rehypeKatex]}>
        {"Before $x^2$ after."}
      </ReactMarkdown>
    </article>,
  );
  const selection = globalThis.getSelection();
  try {
    const article = globalThis.document.querySelector<HTMLElement>(
      "#test-math-selection",
    );
    const paragraph = article?.querySelector("p");
    if (
      article === null ||
      paragraph === undefined ||
      paragraph === null ||
      selection === null
    )
      throw new Error("Expected the math fixture and browser selection");
    const range = article.ownerDocument.createRange();
    range.selectNodeContents(paragraph);
    selection.removeAllRanges();
    selection.addRange(range);

    const oldQuote = range.toString();
    expect(oldQuote).toContain("x^2");
    const draft = extractSelectionAnchor(article, selection, "plan.md");
    expect(draft?.anchor.quote).toBe("Before x2 after.");
    if (draft === null)
      throw new Error("Expected a draft from the text selection");
    const highlights = computeThreadHighlights(
      article,
      article,
      [draft.anchor, { ...draft.anchor, quote: oldQuote }].map(
        (anchor, index) => ({
          id: String(index),
          index,
          anchor,
          state: "open",
          stale: false,
          versionNumber: 1,
        }),
      ),
      null,
    );

    expect(highlights.map(({ quote }) => quote)).toEqual([
      draft.anchor.quote,
      oldQuote,
    ]);
    for (const highlight of highlights)
      expect(highlight.rects.length).toBeGreaterThan(0);
  } finally {
    selection?.removeAllRanges();
    await unmount();
  }
});
