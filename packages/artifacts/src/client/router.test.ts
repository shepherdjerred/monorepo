import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createAppRouter } from "./app.tsx";
import { boardSearch, focusedSearch, inboxSearch } from "./search.ts";

/** The route a URL resolves to, with its params and validated search. */
function resolve(url: string) {
  const router = createAppRouter(
    createMemoryHistory({ initialEntries: [url] }),
  );
  const { pathname, search } = router.state.location;
  const matches = router.matchRoutes(pathname, search);
  const leaf = matches.at(-1);
  return {
    routeId: leaf?.routeId,
    params: leaf?.params,
    search: leaf?.search,
    // Only the root matches: its notFoundComponent renders "Page not found".
    notFound: leaf?.routeId === "__root__",
  };
}

describe("every Artifacts URL keeps its page", () => {
  it.each([
    ["/", "/", {}, { tab: undefined }],
    ["/?tab=kept", "/", {}, { tab: "kept" }],
    ["/?tab=bogus", "/", {}, { tab: undefined }],
    ["/a/art_1", "/a/$artifactId", { artifactId: "art_1" }, { v: undefined }],
    ["/a/art_1?v=2", "/a/$artifactId", { artifactId: "art_1" }, { v: 2 }],
    [
      "/a/art_1?v=0",
      "/a/$artifactId",
      { artifactId: "art_1" },
      { v: undefined },
    ],
    [
      "/a/art_1?v=x",
      "/a/$artifactId",
      { artifactId: "art_1" },
      { v: undefined },
    ],
    [
      "/a/art_1?v=true",
      "/a/$artifactId",
      { artifactId: "art_1" },
      { v: undefined },
    ],
    ["/b/demo", "/b/$slug", { slug: "demo" }, { view: undefined }],
    ["/b/demo?view=canvas", "/b/$slug", { slug: "demo" }, { view: "canvas" }],
    ["/b/demo?view=list", "/b/$slug", { slug: "demo" }, { view: undefined }],
    ["/b/demo/outline", "/b/$slug/outline", { slug: "demo" }, {}],
  ])("%s", (url, routeId, params, search) => {
    const resolved = resolve(url);
    expect(resolved.routeId).toBe(routeId);
    expect(resolved.params).toEqual(params);
    expect(resolved.search).toStrictEqual(search);
    expect(resolved.notFound).toBe(false);
  });

  it.each(["/nowhere", "/b", "/a", "/agent"])("%s is not found", (url) => {
    expect(resolve(url).notFound).toBe(true);
  });

  it("renders the not-found page inside the console shell", async () => {
    const router = createAppRouter(
      createMemoryHistory({ initialEntries: ["/nowhere"] }),
    );
    await router.load();
    const html = renderToStaticMarkup(
      createElement(RouterProvider, { router }),
    );
    expect(html).toContain('class="ui-shell"');
    expect(html).toContain("Page not found");
    expect(html).toContain("Back to the inbox");
  });

  it("keeps only the validated fields of each search schema", () => {
    expect(inboxSearch({ tab: "kept", v: 2 })).toStrictEqual({ tab: "kept" });
    expect(focusedSearch({ v: 2, view: "canvas" })).toStrictEqual({ v: 2 });
    expect(boardSearch({ view: "canvas", tab: "active" })).toStrictEqual({
      view: "canvas",
    });
  });
});
