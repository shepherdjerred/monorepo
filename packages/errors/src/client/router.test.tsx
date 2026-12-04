// @vitest-environment jsdom
import {
  createTestQueryClient,
  mountRouter,
} from "@shepherdjerred/console-client/testing";
import { createThemeStore } from "@shepherdjerred/console-ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory } from "@tanstack/react-router";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { act } from "react";
import { afterEach, describe, expect, test } from "vitest";
import type { AppRouter } from "#shared/trpc-contract.ts";
import { createErrorsRouter, issuesSearch } from "./router.tsx";
import { createErrorsTRPCClient, TRPCProvider } from "./trpc.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const noop = (): void => undefined;
const theme = createThemeStore("errors-theme", {
  storage: () => ({ getItem: () => null, setItem: noop, removeItem: noop }),
  darkQuery: { matches: false, addEventListener: noop },
  root: { dataset: {} },
  onStorage: noop,
});

const ISSUE = "11111111-1111-4111-8111-111111111111";
const EVENT = "22222222-2222-4222-8222-222222222222";

/** The route the router resolves `url` to, with its params and search. */
async function resolve(url: string) {
  const router = createErrorsRouter(
    theme,
    createMemoryHistory({ initialEntries: [url] }),
  );
  await router.load();
  const leaf = router.state.matches.at(-1);
  return {
    router,
    routeId: leaf?.routeId,
    params: leaf?.params,
    search: leaf?.search,
  };
}

const unmounts: (() => void)[] = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
});

// jsdom has no `matchMedia`; the shell asks it for the sidebar breakpoint.
Reflect.set(globalThis, "matchMedia", () => ({
  matches: true,
  addEventListener: noop,
  removeEventListener: noop,
}));

/** The app as the router renders it at `url`, with the shell's reads seeded. */
async function renderAt(url: string) {
  const queryClient = createTestQueryClient();
  const trpcClient = createErrorsTRPCClient();
  const trpc = createTRPCOptionsProxy<AppRouter>({
    client: trpcClient,
    queryClient,
  });
  queryClient.setQueryData(trpc.projects.list.queryKey(), { items: [] });
  queryClient.setQueryData(trpc.releases.list.queryKey({}), { items: [] });
  queryClient.setQueryData(trpc.overview.get.queryKey(), {
    viewer: { login: null, displayName: null },
    totalUnresolved: 0,
    totalRegressed: 0,
    activeIssues7d: 0,
    events24h: 0,
    totalDigestedEvents: 0,
    totalStoredEvents: 0,
    projects: [],
    attentionIssues: [],
  });
  const router = createErrorsRouter(
    theme,
    createMemoryHistory({ initialEntries: [url] }),
  );
  const mounted = await mountRouter(router, (app) => (
    <QueryClientProvider client={queryClient}>
      <TRPCProvider queryClient={queryClient} trpcClient={trpcClient}>
        {app}
      </TRPCProvider>
    </QueryClientProvider>
  ));
  unmounts.push(mounted.unmount);
  return { page: mounted.container, router };
}

describe("errors routes", () => {
  test("validates every inbox search parameter and drops invalid ones", async () => {
    const page = await resolve(
      "/issues?tab=bogus&sort=events&q=1234&project=1&release=2.0.0",
    );
    expect(page.routeId).toBe("/issues");
    expect(page.search).toEqual({
      tab: undefined,
      sort: "events",
      q: "1234",
      release: "2.0.0",
      project: "1",
    });
    expect(issuesSearch({ tab: "regressed", sort: "loudest" })).toEqual({
      tab: "regressed",
      sort: undefined,
      q: undefined,
      release: undefined,
      project: undefined,
    });
  });

  test("resolves issue, event, project and release pages", async () => {
    await expect(resolve(`/issues/${ISSUE}`)).resolves.toMatchObject({
      params: { id: ISSUE },
    });
    const event = await resolve(`/issues/${ISSUE}/events/${EVENT}`);
    expect(event.routeId).toBe("/issues/$id/events/$eventId");
    expect(event.params).toEqual({ id: ISSUE, eventId: EVENT });

    const project = await resolve("/projects/scout-web?tab=muted&sort=x");
    expect(project.params).toEqual({ slug: "scout-web" });
    expect(project.search).toMatchObject({ tab: "muted", sort: undefined });

    const releases = await resolve("/releases?project=scout-web");
    expect(releases.search).toEqual({ project: "scout-web" });
    await expect(resolve("/projects")).resolves.toMatchObject({
      routeId: "/projects",
    });
    await expect(resolve("/")).resolves.toMatchObject({ routeId: "/" });
  });

  test("an unknown path is not found, inside the shell", async () => {
    const { page } = await renderAt("/nope");
    expect(page.querySelector("h1")?.textContent).toBe("Page not found");
    expect(page.querySelector('nav[aria-label="Primary"]')).not.toBeNull();
  });

  test("the overview renders inside the shell from the seeded reads", async () => {
    const { page } = await renderAt("/");
    expect(page.querySelector("h1")?.textContent).toBe("Errors");
    expect(page.textContent).toContain("All clear");
  });

  test("focus moves to the new page's title after navigation, not on first load", async () => {
    const { router } = await renderAt("/");
    expect(document.activeElement).toBe(document.body);

    await act(async () => {
      await router.navigate({ to: "/releases" });
    });
    const heading = document.querySelector("#main-heading");
    expect(heading?.textContent).toBe("Releases");
    expect(document.activeElement).toBe(heading);
  });

  test("writes search values back as plain text", async () => {
    const { router } = await resolve("/issues");
    await router.navigate({
      to: "/issues",
      search: { q: "1234", tab: "regressed" },
    });
    expect(router.state.location.href).toBe("/issues?q=1234&tab=regressed");
  });
});
