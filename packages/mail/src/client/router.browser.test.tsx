import "@shepherdjerred/console-ui/styles/index.css";
import {
  createTestQueryClient,
  mountRouter,
} from "@shepherdjerred/console-client/testing";
import { createThemeStore } from "@shepherdjerred/console-ui";
import {
  assertOptionAShellResponsiveAndAccessible,
  resetBrowserAudit,
} from "@shepherdjerred/console-ui/testing/browser.ts";
import type { AppRouter } from "@shepherdjerred/mail/shared/trpc-contract.ts";
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory } from "@tanstack/react-router";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { act } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { outboxListInput } from "./api.ts";
import { createMailRouter } from "./router.tsx";
import { createMailTRPCClient, TRPCProvider } from "./trpc.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const noop = (): void => undefined;
const theme = createThemeStore("ops-theme", {
  storage: () => ({ getItem: () => null, setItem: noop, removeItem: noop }),
  darkQuery: { matches: false, addEventListener: noop },
  root: { dataset: {} },
  onStorage: noop,
});

const EMPTY_OVERVIEW = {
  counts: {
    all: 0,
    queued: 0,
    sending: 0,
    retrying: 0,
    active: 0,
    sent: 0,
    failed: 0,
    sent24h: 0,
    failed24h: 0,
  },
  relay: {
    enabled: true,
    upstreamHost: "smtp.fastmail.com",
    upstreamPort: 587,
    smtpListenerPort: 25,
    smtpTlsCertExpiresAt: null,
    retentionDays: 30,
  },
  clients: [],
};

/** The route the router resolves `url` to, with its params and search. */
async function resolve(url: string) {
  const router = createMailRouter(
    theme,
    createMemoryHistory({ initialEntries: [url] }),
  );
  await router.load();
  const leaf = router.state.matches.at(-1);
  return { router, routeId: leaf?.routeId, params: leaf?.params, leaf };
}

const unmounts: (() => void)[] = [];
afterEach(async () => {
  await resetBrowserAudit(unmounts);
  vi.restoreAllMocks();
});

/** The app mounted at `url`, with the outbox's reads seeded empty. */
async function mountAt(url: string) {
  const queryClient = createTestQueryClient();
  const trpcClient = createMailTRPCClient();
  const trpc = createTRPCOptionsProxy<AppRouter>({
    client: trpcClient,
    queryClient,
  });
  queryClient.setQueryData(trpc.overview.queryKey(), EMPTY_OVERVIEW);
  for (const filter of [{}, { status: "failed" as const }]) {
    queryClient.setQueryData(
      trpc.messages.list.queryKey(outboxListInput(filter)),
      { items: [], total: 0 },
    );
  }
  const router = createMailRouter(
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

describe("mail routes", () => {
  test("validates the outbox search and resolves a message by id", async () => {
    const outbox = await resolve("/?status=bogus&client=media&q=1234&extra=x");
    expect(outbox.routeId).toBe("/");
    // The router keeps unknown raw keys beside the validated ones; the pages
    // read only the validated keys.
    expect(outbox.leaf?.search).toMatchObject({
      status: undefined,
      client: "media",
      q: "1234",
    });

    const message = await resolve("/messages/msg_failed_3");
    expect(message.routeId).toBe("/messages/$id");
    expect(message.params).toEqual({ id: "msg_failed_3" });
  });

  test("an unknown path is not found, inside the shell", async () => {
    const { page } = await mountAt("/nope");
    expect(page.querySelector("h1")?.textContent).toBe("Page not found");
    expect(page.querySelector('nav[aria-label="Primary"]')).not.toBeNull();
  });

  test("focus moves to the new page's title after navigation, not on first load", async () => {
    const { page, router } = await mountAt("/");
    expect(page.querySelector("h1")?.textContent).toBe("Outbox");
    expect(document.activeElement).toBe(document.body);

    // A filter change keeps the reader where they are.
    await act(async () => {
      await router.navigate({ to: "/", search: { status: "failed" } });
    });
    expect(page.querySelector("h1")?.textContent).toBe("Failed");
    expect(document.activeElement).toBe(document.body);

    await act(async () => {
      await router.navigate({ to: "/nope" });
    });
    const heading = document.querySelector("#main-heading");
    expect(heading?.textContent).toBe("Page not found");
    expect(document.activeElement).toBe(heading);
  });

  test("writes search values back as plain text", async () => {
    const { router } = await resolve("/");
    await router.navigate({ to: "/", search: { q: "1234", status: "sent" } });
    expect(router.state.location.href).toBe("/?q=1234&status=sent");
  });

  test("renders Option A shell and ⌘K palette with 0 axe violations across themes and viewports", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(Response.json({ results: [], consoles: {} })),
    );
    await mountAt("/");
    await assertOptionAShellResponsiveAndAccessible({
      paletteQuery: "Sent",
    });
  }, 20_000);
});
