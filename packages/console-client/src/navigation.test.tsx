// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  parseSearchWith,
  stringifySearchWith,
} from "@tanstack/react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  RouterLink,
  routerHrefLink,
  useRouteSearch,
  useSearchUpdate,
} from "./navigation.tsx";
import { searchText, zodSearch } from "./router.tsx";
import { renderWithRouter } from "./testing.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const listSearch = zodSearch({ q: searchText, tab: z.enum(["open", "all"]) });

function List() {
  const { q = "-", tab = "-" } = useRouteSearch(listSearch);
  const update = useSearchUpdate();
  return (
    <main>
      <output>{`${q}|${tab}`}</output>
      <button
        type="button"
        onClick={() => {
          update({ tab: "all", q: undefined }, { replace: true });
        }}
      >
        All
      </button>
      <RouterLink href="/list?q=disk#rows">Disk</RouterLink>
    </main>
  );
}

const unmounts: (() => void)[] = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
});

async function mount(url: string) {
  const rootRoute = createRootRoute();
  const listRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/list",
    validateSearch: listSearch,
    component: List,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([listRoute]),
    history: createMemoryHistory({ initialEntries: [url] }),
    parseSearch: parseSearchWith((value) => value),
    stringifySearch: stringifySearchWith(JSON.stringify),
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    await router.load();
    root.render(<RouterProvider router={router} />);
  });
  unmounts.push(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  return { router, container };
}

describe("useRouteSearch and useSearchUpdate", () => {
  it("reads typed search and writes a patch that keeps the other keys", async () => {
    const { router, container } = await mount("/list?q=1234&tab=bogus&x=1");
    expect(container.querySelector("output")?.textContent).toBe("1234|-");

    await act(async () => {
      container.querySelector("button")?.click();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(router.state.location.search).toEqual({ tab: "all", x: 1 });
    });
    expect(container.querySelector("output")?.textContent).toBe("-|all");
    // `replace`: the patch took the place of the first entry.
    expect(router.history.length).toBe(1);
  });
});

describe("RouterLink", () => {
  it("renders an href with its query and fragment, and marks only the exact page current", () => {
    const html = renderWithRouter(
      <nav>
        <RouterLink href="/list?q=disk">Disk</RouterLink>
        <RouterLink href="/list?q=cpu">CPU</RouterLink>
        <RouterLink href="/list#rows">Rows</RouterLink>
      </nav>,
      { url: "/list?q=disk" },
    );
    expect(html).toContain(
      '<a href="/list?q=disk" data-status="active" aria-current="page">Disk</a>',
    );
    expect(html).toContain('<a href="/list?q=cpu">CPU</a>');
    expect(html).toContain('<a href="/list#rows">Rows</a>');
  });

  it("navigates on click with the query string intact", async () => {
    const { router, container } = await mount("/list");
    await act(async () => {
      container.querySelector("a")?.click();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(router.state.location.search).toEqual({ q: "disk" });
    });
    expect(router.state.location.pathname).toBe("/list");
    expect(router.state.location.hash).toBe("rows");
    expect(container.querySelector("output")?.textContent).toBe("disk|-");
  });

  it("serves as console-ui's renderLink", () => {
    const html = renderWithRouter(
      routerHrefLink({
        href: "/list?tab=open",
        className: "ui-back-link",
        "aria-current": undefined,
        children: "Back",
      }),
    );
    expect(html).toBe('<a href="/list?tab=open" class="ui-back-link">Back</a>');
  });
});
