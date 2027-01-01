import type { RichTextInline } from "@shepherdjerred/orange/shared/types.ts";
import type {
  UpstreamComment,
  UpstreamStory,
} from "@shepherdjerred/orange/server/hn-upstream/types.ts";
import type { SsrfSafeFetchFn as SafeFetchFn } from "@shepherdjerred/errors-config/ssrf";

export type FakePage = {
  readonly body: string;
  readonly status?: number;
};

/** Answers from a fixed map of URLs; anything else is a 404. */
export function createFakeSafeFetch(pages: Readonly<Record<string, FakePage>>) {
  const calls: string[] = [];
  const safeFetch: SafeFetchFn = (url) => {
    calls.push(url);
    const page = pages[url];
    const status = page === undefined ? 404 : (page.status ?? 200);
    return Promise.resolve({
      ok: status >= 200 && status < 300,
      status,
      finalUrl: url,
      contentType: "text/html",
      body: page?.body ?? "",
    });
  };
  return { safeFetch, calls };
}

export function makeStory(
  overrides: Partial<UpstreamStory> = {},
): UpstreamStory {
  return {
    id: 1001,
    title: "Compiler notes",
    url: "https://blog.example.com/post",
    domain: "blog.example.com",
    by: "alice",
    score: 120,
    descendants: 3,
    time: 1_730_000_000,
    itemType: "story",
    dead: false,
    textBlocks: [],
    ...overrides,
  };
}

export function makeComment(
  id: number,
  children: readonly RichTextInline[],
  overrides: Partial<UpstreamComment> = {},
): UpstreamComment {
  return {
    id,
    parentId: 1001,
    by: "bob",
    time: 1_730_000_100,
    blocks: [{ type: "paragraph", children }],
    deleted: false,
    dead: false,
    children: [],
    ...overrides,
  };
}

export function link(href: string): RichTextInline {
  return { type: "link", href, label: href };
}
