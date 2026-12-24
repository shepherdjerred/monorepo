import { describe, expect, it } from "vitest";
import {
  findMarkdownEntityRefs,
  replaceMarkdownText,
  type MarkdownNode,
} from "./markdown.ts";

function text(value: string): MarkdownNode {
  return { type: "text", value };
}
function parent(type: string, ...children: MarkdownNode[]): MarkdownNode {
  return { type, children };
}
function code(value: string): MarkdownNode {
  return { type: "inlineCode", value };
}
function link(url: string, label: string): MarkdownNode {
  return { type: "link", url, children: [text(label)] };
}
function ids(tree: MarkdownNode, options?: { urls: boolean }) {
  return findMarkdownEntityRefs(tree, options).map(({ id }) => id);
}

describe("findMarkdownEntityRefs", () => {
  it("reads prose at any depth, but not code or link labels", () => {
    const tree = parent(
      "root",
      parent("paragraph", text("AI-1 "), parent("strong", text("SJ-2"))),
      { type: "code", value: "AI-3" },
      parent("paragraph", code("AI-4"), link("https://x.test/", "AI-5")),
      parent("paragraph", parent("linkReference", text("AI-6"))),
    );
    expect(ids(tree)).toEqual(["AI-1", "SJ-2"]);
  });

  it("reads links to our own pages only when asked", () => {
    const tree = parent(
      "paragraph",
      link("https://github.com/shepherdjerred/monorepo/pull/7", "the fix"),
      text(" and AI-1"),
    );
    expect(ids(tree)).toEqual(["AI-1"]);
    expect(ids(tree, { urls: true })).toEqual([
      "shepherdjerred/monorepo#7",
      "AI-1",
    ]);
  });

  it.each([
    "AI-3",
    "#AI-3",
    "mailto:AI-3",
    "/issues/AI-3",
    "https://x.test/ AI-3",
    "#https://tracker.tailnet-1a49.ts.net/issues/AI-3",
  ])("does not read the link address %j as ours", (url) => {
    expect(ids(link(url, "it"), { urls: true })).toEqual([]);
  });

  it.each([
    ["code", code("oven-sh/bun")],
    ["emphasis", parent("strong", text("oven-sh/bun"))],
    ["a link's label", link("https://x.test/", "oven-sh/bun")],
    ["a link's address", link("https://github.com/oven-sh/bun", "Bun")],
  ])("sees another repository in %s before a pull request", (_name, repo) => {
    expect(ids(parent("paragraph", repo, text(" PR #12")))).toEqual([]);
    expect(
      ids(
        parent("paragraph", repo, text(" "), parent("strong", text("PR #12"))),
      ),
    ).toEqual([]);
  });

  it("links a pull request in the sentence after a path in code", () => {
    const tree = parent("paragraph", code("ci/prod"), text(". PR #12"));
    expect(ids(tree)).toEqual(["shepherdjerred/monorepo#12"]);
  });

  it("does not carry text from one block into the next", () => {
    const tree = parent(
      "root",
      parent("paragraph", text("oven-sh/bun ")),
      parent("paragraph", text("PR #12")),
    );
    expect(ids(tree)).toEqual(["shepherdjerred/monorepo#12"]);
  });
});

describe("replaceMarkdownText", () => {
  it("replaces prose and leaves the rest of the tree as it was", () => {
    const kept = [code("AI-1"), link("https://x.test/", "AI-2")];
    const tree = { ...parent("paragraph", text("AI-3"), ...kept), extra: 1 };
    expect(
      replaceMarkdownText(tree, (value, matches) => [
        text(`${value} ${String(matches.length)}`),
      ]),
    ).toEqual({
      ...parent("paragraph", text("AI-3 1"), ...kept),
      extra: 1,
    });
  });
});
