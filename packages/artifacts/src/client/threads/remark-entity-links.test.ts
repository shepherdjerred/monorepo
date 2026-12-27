import { describe, expect, test } from "vitest";
import { remarkEntityLinks } from "./remark-entity-links.ts";

describe("remarkEntityLinks", () => {
  const transform = remarkEntityLinks();

  test("links Tracker, Forum, Incident, Security, and PR references to their canonical URLs", () => {
    const tree = transform({
      type: "root",
      children: [
        {
          type: "paragraph",
          children: [
            {
              type: "text",
              value:
                "Tracked in AI-2045 (FM-1125), INC-42, SEC-7, and fixed by PR #6828.",
            },
          ],
        },
      ],
    });

    expect(tree).toEqual({
      type: "root",
      children: [
        {
          type: "paragraph",
          children: [
            { type: "text", value: "Tracked in " },
            {
              type: "link",
              url: "https://tracker.tailnet-1a49.ts.net/issues/AI-2045",
              children: [{ type: "text", value: "AI-2045" }],
            },
            { type: "text", value: " (" },
            {
              type: "link",
              url: "https://tracker.tailnet-1a49.ts.net/forum/FM-1125",
              children: [{ type: "text", value: "FM-1125" }],
            },
            { type: "text", value: "), " },
            {
              type: "link",
              url: "https://hub.tailnet-1a49.ts.net/incidents/INC-42",
              children: [{ type: "text", value: "INC-42" }],
            },
            { type: "text", value: ", " },
            {
              type: "link",
              url: "https://hub.tailnet-1a49.ts.net/security/findings?q=SEC-7&focus=0",
              children: [{ type: "text", value: "SEC-7" }],
            },
            { type: "text", value: ", and fixed by " },
            {
              type: "link",
              url: "https://github.com/shepherdjerred/monorepo/pull/6828",
              children: [{ type: "text", value: "PR #6828" }],
            },
            { type: "text", value: "." },
          ],
        },
      ],
    });
  });

  test("leaves inline code, fenced code blocks, and existing links untouched", () => {
    const tree = {
      type: "root",
      children: [
        {
          type: "paragraph",
          children: [
            { type: "inlineCode", value: "AI-2045" },
            {
              type: "link",
              url: "https://example.com/custom",
              children: [{ type: "text", value: "INC-42 and PR #6828" }],
            },
          ],
        },
        {
          type: "code",
          value: "AI-2045 SEC-7",
        },
      ],
    };

    expect(transform(tree)).toEqual(tree);
  });

  test("skips references whose page does not show an individual item", () => {
    const tree = {
      type: "paragraph",
      children: [{ type: "text", value: "Queued in MB-9 and MT-3" }],
    };

    expect(transform(tree)).toEqual(tree);
  });
});
