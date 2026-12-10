import { createMemoryHistory } from "@tanstack/react-router";
import { describe, expect, it } from "vitest";
import { createArtifactsRouter } from "./router.tsx";

/** The route a URL resolves to, with its params and validated search. */
function resolve(url: string) {
  const router = createArtifactsRouter(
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
    ["/b/demo", "/b/$slug", { slug: "demo" }, { view: undefined }],
    ["/b/demo?view=canvas", "/b/$slug", { slug: "demo" }, { view: "canvas" }],
    ["/b/demo?view=list", "/b/$slug", { slug: "demo" }, { view: undefined }],
    ["/b/demo/outline", "/b/$slug/outline", { slug: "demo" }, {}],
  ])("%s", (url, routeId, params, search) => {
    const resolved = resolve(url);
    expect(resolved.routeId).toBe(routeId);
    expect(resolved.params).toEqual(params);
    expect(resolved.search).toMatchObject(search);
    expect(resolved.notFound).toBe(false);
  });

  it.each(["/nowhere", "/b", "/a", "/agent"])("%s is not found", (url) => {
    expect(resolve(url).notFound).toBe(true);
  });
});
