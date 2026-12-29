import "@shepherdjerred/console-ui/styles/index.css";
import "#client/styles/markdown.css";

import { mountBrowserNode } from "@shepherdjerred/console-ui/testing/browser.ts";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { expect, test } from "vitest";
import { noop } from "#client/lib/noop.ts";
import { findTextMatchRange } from "#client/lib/text-selection.ts";
import { MARKDOWN_COMPONENTS } from "#client/viewers/markdown-components.tsx";
import { MarkdownRenderContext } from "./render-context.ts";

const PREFIX = "https://content.example/_t/demo/";
const PR = "https://github.com/oven-sh/bun/pull/42?view=all#discussion_r1";
const ISSUE = "https://tracker.tailnet-1a49.ts.net/issues/AI-23";
const FORUM = "https://tracker.tailnet-1a49.ts.net/forum/FM-45";
const ERROR = "https://errors.tailnet-1a49.ts.net/issues/ERR-10";
const EVENT = `${ERROR}/events/22222222-2222-4222-8222-222222222222`;
const markdown = `Review ${PR} before launch.

See [**Implementation**](${ISSUE}), <${FORUM}>, <${ERROR}>, and <${EVENT}>.

[Ordinary](https://github.com/oven-sh/bun/issues/42), [lookalike](https://github.com.example/oven-sh/bun/pull/42), [attachment](./results.txt), and [section](#section).`;

test("renders entity links with compact URL labels and retains prior comment selections", async () => {
  const unmount = await mountBrowserNode(
    <article className="ar-md" id="test-entity-document">
      <MarkdownRenderContext
        value={{
          documentUrl: `${PREFIX}plan.md`,
          prefix: PREFIX,
          onViewChange: noop,
          ranges: [],
          commentMode: false,
          state: null,
          onOpenLightbox: noop,
        }}
      >
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={MARKDOWN_COMPONENTS}
        >
          {markdown}
        </ReactMarkdown>
      </MarkdownRenderContext>
    </article>,
  );
  try {
    const article = globalThis.document.querySelector<HTMLElement>(
      "#test-entity-document",
    );
    expect(article).not.toBeNull();
    if (article === null) return;

    expect(
      Array.from(
        article.querySelectorAll<HTMLAnchorElement>(".ar-md-entity"),
        (link) => [
          link.dataset["entityKind"],
          link.getAttribute("href"),
          link.textContent,
        ],
      ),
    ).toEqual([
      ["pull-request", PR, "oven-sh/bun#42"],
      ["tracker-issue", ISSUE, "Implementation"],
      ["forum-thread", FORUM, "FM-45"],
      ["error", ERROR, "ERR-10"],
      ["error", EVENT, "ERR-10 · Event 22222222"],
    ]);
    expect(article.querySelector(".ar-md-entity strong")?.textContent).toBe(
      "Implementation",
    );
    expect(
      article.querySelector(".ar-md-entity svg")?.getAttribute("aria-hidden"),
    ).toBe("true");
    expect(
      Array.from(article.querySelectorAll("a:not(.ar-md-entity)"), (link) =>
        link.getAttribute("href"),
      ),
    ).toEqual([
      "https://github.com/oven-sh/bun/issues/42",
      "https://github.com.example/oven-sh/bun/pull/42",
      `${PREFIX}results.txt`,
      "#section",
    ]);

    expect(
      findTextMatchRange(article, { quote: "oven-sh/bun#42" })?.toString(),
    ).toBe("oven-sh/bun#42");
    expect(
      findTextMatchRange(article, {
        quote: "github.com/oven-sh/bun",
      })?.toString(),
    ).toBe("oven-sh/bun#42");
    expect(
      findTextMatchRange(article, { quote: `Review ${PR} before` })?.toString(),
    ).toBe("Review oven-sh/bun#42 before");
    expect(
      findTextMatchRange(article, {
        quote: `See Implementation, ${FORUM}`,
      })?.toString(),
    ).toBe("See Implementation, FM-45");
  } finally {
    await unmount();
  }
});
