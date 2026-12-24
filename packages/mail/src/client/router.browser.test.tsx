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
import type { AdminMessagesResponse } from "@shepherdjerred/mail/shared/contract.ts";
import type { AppRouter } from "@shepherdjerred/mail/shared/trpc-contract.ts";
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory } from "@tanstack/react-router";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { act } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { outboxListInput } from "./api.ts";
import type { OutboxFilter } from "./format.ts";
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

/** One page of a stored outbox of `total` messages, numbered from the newest. */
function outboxPage(total: number, offset: number): AdminMessagesResponse {
  return {
    total,
    items: Array.from(
      { length: Math.max(0, Math.min(50, total - offset)) },
      (_, index) => {
        const position = String(offset + index + 1);
        return {
          id: `msg_${position}`,
          clientId: "media",
          protocol: "http",
          rfcMessageId: `<msg_${position}@example.com>`,
          mailFrom: "media@example.com",
          recipients: ["reader@example.com"],
          fromHeader: "Media <media@example.com>",
          toHeader: "reader@example.com",
          subject: `Message ${position}`,
          tag: null,
          sizeBytes: 1024,
          status: "sent",
          attemptCount: 1,
          nextAttemptAt: "2026-11-24T16:00:00.000Z",
          createdAt: "2026-11-24T16:00:00.000Z",
          updatedAt: "2026-11-24T16:00:02.000Z",
          sentAt: "2026-11-24T16:00:02.000Z",
          failedAt: null,
          lastSmtpCode: 250,
          lastSmtpResponse: "2.0.0 Ok",
          lastError: null,
        };
      },
    ),
  };
}

type SeededPage = {
  readonly filter: OutboxFilter;
  readonly offset: number;
  readonly total: number;
};

/**
 * The app mounted at `url`, with the outbox's reads seeded empty, or with the
 * given pages.
 */
async function mountAt(url: string, pages: readonly SeededPage[] = []) {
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
  for (const { filter, offset, total } of pages) {
    queryClient.setQueryData(
      trpc.messages.list.queryKey(outboxListInput(filter, offset)),
      outboxPage(total, offset),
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

/** The outbox's rows, its count and the pager's links, as a reader sees them. */
function readOutbox(page: HTMLElement) {
  const subjects = [...page.querySelectorAll(".mail-subject-link")].map(
    (link) => link.textContent,
  );
  const pager = page.querySelector('nav[aria-label="Outbox pages"]');
  return {
    first: subjects[0],
    last: subjects.at(-1),
    count: page.querySelector(".ui-count")?.textContent,
    links:
      pager === null
        ? null
        : [...pager.querySelectorAll("a")].map((link) => [
            link.textContent,
            link.getAttribute("href"),
          ]),
  };
}

async function clickLink(page: HTMLElement, text: string) {
  const link = [...page.querySelectorAll("main a")].find(
    (candidate) => candidate.textContent === text,
  );
  if (!(link instanceof HTMLElement)) throw new TypeError(`No link "${text}"`);
  await act(async () => {
    link.click();
    await Promise.resolve();
  });
}

describe("outbox pages", () => {
  const all: OutboxFilter = {};
  const threePages = [0, 50, 100].map((offset) => ({
    filter: all,
    offset,
    total: 134,
  }));

  test("every message is reachable from the first page to the last", async () => {
    const { page, router } = await mountAt("/", threePages);
    expect(readOutbox(page)).toEqual({
      first: "Message 1",
      last: "Message 50",
      count: "1–50 of 134 messages",
      links: [["Older", "/?offset=50"]],
    });

    await clickLink(page, "Older");
    await vi.waitFor(() => {
      expect(readOutbox(page)).toEqual({
        first: "Message 51",
        last: "Message 100",
        count: "51–100 of 134 messages",
        links: [
          ["Newest", "/"],
          ["Older", "/?offset=100"],
        ],
      });
      // The new page starts at its title, not at the pager that was clicked.
      expect(document.activeElement).toBe(page.querySelector("#main-heading"));
    });

    await clickLink(page, "Older");
    await vi.waitFor(() => {
      expect(readOutbox(page)).toEqual({
        first: "Message 101",
        last: "Message 134",
        count: "101–134 of 134 messages",
        links: [["Newest", "/"]],
      });
    });
    expect(router.state.location.href).toBe("/?offset=100");
    // The sidebar still marks the list the reader is in, and a page is not a
    // filter to clear.
    expect(
      page.querySelector('nav[aria-label="Primary"] [aria-current="page"]')
        ?.textContent,
    ).toContain("All messages");
    expect(page.textContent).not.toContain("Clear filters");

    await clickLink(page, "Newest");
    await vi.waitFor(() => {
      expect(readOutbox(page).first).toBe("Message 1");
    });
    expect(router.state.location.href).toBe("/");
  });

  test("paging keeps the filter, and changing the filter drops the page", async () => {
    const filter = { status: "sent", client: "media", q: "a b" } as const;
    const { page, router } = await mountAt(
      "/?status=sent&client=media&q=a+b&offset=50",
      [
        { filter, offset: 50, total: 134 },
        { filter: { ...filter, q: "a bc" }, offset: 0, total: 60 },
        { filter: all, offset: 50, total: 134 },
      ],
    );
    expect(readOutbox(page).links).toEqual([
      ["Newest", "/?status=sent&client=media&q=a+b"],
      ["Older", "/?status=sent&client=media&q=a+b&offset=100"],
    ]);

    const search = page.querySelector<HTMLInputElement>('input[name="q"]');
    if (search === null) throw new Error("No search field");
    search.focus();
    await userEvent.type(search, "c");
    await vi.waitFor(() => {
      expect(readOutbox(page).count).toBe("1–50 of 60 messages");
    });
    expect(router.state.location.search).toMatchObject({ q: "a bc" });
    expect(router.state.location.href).not.toContain("offset");
    // Typing never moves the reader out of the search field.
    expect(document.activeElement).toBe(search);

    await act(async () => {
      await router.navigate({ to: "/", search: { offset: 50 } });
    });
    const failed = page.querySelector<HTMLElement>(
      'nav[aria-label="Primary"] a[href="/?status=failed"]',
    );
    await act(async () => {
      failed?.click();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(router.state.location.href).toBe("/?status=failed");
    });
  });

  test("a page past the end says so and links to the last page", async () => {
    const { page, router } = await mountAt("/?offset=5000", [
      ...threePages,
      { filter: all, offset: 5000, total: 134 },
    ]);
    expect(page.textContent).toContain(
      "This page is past the end of the list.",
    );
    expect(readOutbox(page)).toMatchObject({
      count: "134 messages",
      links: null,
    });
    await clickLink(page, "Go to the last page");
    await vi.waitFor(() => {
      expect(readOutbox(page).last).toBe("Message 134");
    });
    expect(router.state.location.href).toBe("/?offset=100");
  });

  test("the last page ends exactly at a full page, and one page has no pager", async () => {
    const full = await mountAt("/?offset=50", [
      { filter: all, offset: 50, total: 100 },
    ]);
    expect(readOutbox(full.page).links).toEqual([["Newest", "/"]]);

    const past = await mountAt("/?offset=100", [
      { filter: all, offset: 100, total: 100 },
    ]);
    expect(past.page.querySelector(".ui-state a")?.getAttribute("href")).toBe(
      "/?offset=50",
    );

    const single = await mountAt("/", [{ filter: all, offset: 0, total: 50 }]);
    expect(readOutbox(single.page)).toMatchObject({
      count: "50 messages",
      links: null,
    });
  });

  test("the top bar's palette and outbox searches have their own icon and name", async () => {
    const { page } = await mountAt("/");
    const iconOf = (name: string) =>
      page
        .querySelector(`button.ui-topbar-btn[aria-label="${name}"] svg`)
        ?.classList.contains("lucide-text-search");
    expect(iconOf("Search Mail and platform")).toBe(false);
    expect(iconOf("Search outbox")).toBe(true);
  });
});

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
