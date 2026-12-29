import type { IrisMessage } from "@shepherdjerred/iris-protocol/messages";
import { SafeMarkdown } from "@shepherdjerred/iris-ui/markdown";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import {
  MessageOutcomeBanner,
  resolveMessageErrorText,
} from "#src/features/chat/format/message-outcome.tsx";
import {
  groupSourcesByDomain,
  humanizeUrlSlug,
} from "#src/features/chat/format/source-labels.ts";
import { resolveHeroSource } from "#src/features/chat/image-lightbox.tsx";

function makeAssistantMessage(
  overrides: Partial<IrisMessage> & { readonly errorText?: string } = {},
): IrisMessage {
  return {
    id: "msg-1",
    localKey: "msg-1",
    sessionId: "sess-1",
    parentMessageId: "user-1",
    role: "assistant",
    source: "web",
    status: "complete",
    createdAt: "2026-12-29T00:00:00.000Z",
    updatedAt: "2026-12-29T00:00:00.000Z",
    seq: 2,
    parts: [],
    ...overrides,
  };
}

describe("sources-strip slug humanization & grouping", () => {
  test("humanizes URL slugs into sentence-case titles and strips file extensions", () => {
    expect(
      humanizeUrlSlug("december-31-deadline-new-copilot-eligible-pcs.html"),
    ).toBe("December 31 deadline new copilot eligible pcs");
    expect(humanizeUrlSlug("pricing_guide.php")).toBe("Pricing guide");
    expect(humanizeUrlSlug("docs__getting-started.htm")).toBe(
      "Docs getting started",
    );
  });

  test("groups sources by domain with humanized titles and muted clean path subtitles when no explicit title is provided", () => {
    const groups = groupSourcesByDomain([
      {
        type: "source_url",
        partId: "s1",
        url: "https://www.windowscentral.com/news/december-31-deadline-new-copilot-eligible-pcs.html",
      },
      {
        type: "source_url",
        partId: "s2",
        url: "https://www.windowscentral.com/reviews/surface-laptop-7",
        title: "windowscentral.com",
      },
      {
        type: "source_url",
        partId: "s3",
        url: "https://www.windowscentral.com/guides/battery-tips",
        title: "Surface Battery Life Guide",
      },
    ]);

    expect(groups).toHaveLength(1);
    const items = groups[0]?.items ?? [];
    expect(items).toHaveLength(3);
    expect(items[0]?.drawerLabel).toBe(
      "December 31 deadline new copilot eligible pcs",
    );
    expect(items[0]?.drawerSubtitle).toBe(
      "/news/december-31-deadline-new-copilot-eligible-pcs.html",
    );
    expect(items[1]?.drawerLabel).toBe("Surface laptop 7");
    expect(items[1]?.drawerSubtitle).toBe("/reviews/surface-laptop-7");
    expect(items[2]?.drawerLabel).toBe("Surface Battery Life Guide");
    expect(items[2]?.drawerSubtitle).toBeUndefined();
  });
});

describe("MessageOutcomeBanner errorText & empty reply display", () => {
  test("renders inline error banner with errorText and Retry button when parentMessageId is present", () => {
    const msg = makeAssistantMessage({
      status: "error",
      errorText: "Upstream Gemini 503 overloaded",
    });
    expect(resolveMessageErrorText(msg)).toBe("Upstream Gemini 503 overloaded");

    const html = renderToStaticMarkup(
      <MessageOutcomeBanner
        message={msg}
        hasActivitySegments={false}
        hasContentSegments={false}
        onRegenerate={() => {
          /* no-op */
        }}
      />,
    );
    expect(html).toContain("iris-error-banner");
    expect(html).toContain("Upstream Gemini 503 overloaded");
    expect(html).toContain("Retry");
  });

  test("falls back to default error message and omits Retry when parentMessageId is null", () => {
    const msg = makeAssistantMessage({
      status: "error",
      parentMessageId: null,
    });
    const html = renderToStaticMarkup(
      <MessageOutcomeBanner
        message={msg}
        hasActivitySegments={false}
        hasContentSegments={false}
        onRegenerate={() => {
          /* no-op */
        }}
      />,
    );
    expect(html).toContain("This response failed to complete.");
    expect(html).not.toContain("Retry");
  });

  test("renders muted completion note when complete turn has activity steps but zero content segments", () => {
    const msg = makeAssistantMessage({ status: "complete" });
    const emptyHtml = renderToStaticMarkup(
      <MessageOutcomeBanner
        message={msg}
        hasActivitySegments
        hasContentSegments={false}
        onRegenerate={() => {
          /* no-op */
        }}
      />,
    );
    expect(emptyHtml).toContain("Completed without a reply.");

    const normalHtml = renderToStaticMarkup(
      <MessageOutcomeBanner
        message={msg}
        hasActivitySegments
        hasContentSegments
        onRegenerate={() => {
          /* no-op */
        }}
      />,
    );
    expect(normalHtml).toBe("");
  });
});

describe("SafeMarkdown user message rendering via React SSR", () => {
  test("renders italics, snake_case, soft breaks, lists, and autolinked URLs cleanly", () => {
    const html = renderToStaticMarkup(
      <SafeMarkdown
        keyPrefix="u1"
        preserveLineBreaks
        content={
          "Are you _sure_ about snake_case_var?\nNext line https://example.com/a\n\n- one\n- two"
        }
      />,
    );
    expect(html).toContain("<em>sure</em>");
    expect(html).toContain("snake_case_var");
    expect(html).toContain("<br/>");
    expect(html).toContain('href="https://example.com/a"');
    expect(html).toContain("<li>one</li>");
    expect(html).toContain("<li>two</li>");
  });
});

describe("ImageLightbox resolveHeroSource safety", () => {
  test("returns null when triggerEl is null or undefined (no document.activeElement fallback)", () => {
    const fakeDialog = {
      contains: () => false,
    };
    expect(resolveHeroSource(null, fakeDialog)).toBeNull();
    expect(resolveHeroSource(undefined, fakeDialog)).toBeNull();
  });
});
