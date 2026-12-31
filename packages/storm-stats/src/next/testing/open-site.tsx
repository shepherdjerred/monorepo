import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  RouterContextProvider,
  createMemoryHistory,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { afterEach, vi } from "vitest";
import { render } from "vitest-browser-react";
import "@shepherdjerred/storm-theme/styles.css";
import "@shepherdjerred/storm-theme/site.css";
import "@shepherdjerred/storm-theme/react.css";
import nextHtml from "#page/next.html?raw";
import { renderStatsChrome } from "@shepherdjerred/storm-stats/rendering/stats-chrome.ts";
import {
  EVENTS_TAB,
  STATS_SECTIONS,
} from "@shepherdjerred/storm-stats/next/frame/sections.ts";
import { connectStaticChrome } from "@shepherdjerred/storm-stats/next/frame/static-chrome.ts";
import { createStatsRouter } from "@shepherdjerred/storm-stats/next/router.ts";
import { StatsSite } from "@shepherdjerred/storm-stats/next/site.tsx";
import {
  requireElement,
  startStormPage,
} from "@shepherdjerred/storm-stats/web/start-page.ts";
import "@shepherdjerred/storm-stats/next/styles/site.css";

type Answer = { readonly status?: number; readonly body: unknown };

const FORUM_VIEWER = "https://ts-mc.net/storm-stats/viewer";

const viewer = (role: "public" | "staff", publicEnabled = true) => ({
  body: {
    role,
    serverName: "Sample server",
    publicEnabled,
    generatedAt: "2026-12-09T12:00:00Z",
  },
});

export const STAFF = { "/api/v1/viewer": viewer("staff") };
export const PAUSED = { "/api/v1/viewer": viewer("public", false) };
export const MODERATOR = {
  [FORUM_VIEWER]: {
    body: { viewer: { id: 1, username: "Sample" }, canView: true },
  },
};

const DEFAULT_ANSWERS: Readonly<Record<string, Answer>> = {
  "/api/v1/viewer": viewer("public"),
  [FORUM_VIEWER]: { body: { viewer: null, canView: false } },
};

/** Lets a test change what the API answers while the site is open. */
export type SiteAnswers = Record<string, Answer>;

/**
 * Opens the redesigned site at an address, in its real page HTML.
 *
 * `answers` maps each API address, with its query, to made-up data. An address
 * without an answer gets the server's 404, so a page's test fails until it
 * names every read the page makes.
 */
export async function openSite(
  address: string,
  options: {
    readonly mode?: "light" | "dark";
    readonly answers?: SiteAnswers;
    /** Shown instead of the site's page and frame, to test one part. */
    readonly part?: ReactNode;
  } = {},
) {
  const { mode = "light", answers = {} } = options;
  vi.stubGlobal("fetch", (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input);
    const answer = answers[url] ?? DEFAULT_ANSWERS[url];
    return Promise.resolve(
      answer === undefined
        ? Response.json({ error: "Not found" }, { status: 404 })
        : Response.json(answer.body, { status: answer.status ?? 200 }),
    );
  });

  // Scripts set through innerHTML don't run, so this adds only markup.
  const shell = new DOMParser().parseFromString(
    renderStatsChrome(nextHtml, new Date("2026-07-15T12:00:00Z"), {
      sections: STATS_SECTIONS,
      tabs: [EVENTS_TAB],
    }),
    "text/html",
  );
  const html = document.documentElement;
  Object.assign(html.dataset, shell.documentElement.dataset);
  html.lang = "en";
  html.style.colorScheme = mode;
  document.title = shell.title;
  document.head.querySelector("style[data-palette]")?.remove();
  const palette = document.createElement("style");
  palette.dataset["palette"] = "";
  palette.textContent = shell.head.querySelector("style")?.textContent ?? "";
  document.head.append(palette);
  document.body.innerHTML = shell.body.innerHTML;
  startStormPage();

  const router = createStatsRouter(
    createMemoryHistory({ initialEntries: [address] }),
  );
  connectStaticChrome(router);
  await render(
    options.part === undefined ? (
      <StatsSite router={router} />
    ) : (
      <QueryClientProvider client={new QueryClient()}>
        <RouterContextProvider router={router}>
          {options.part}
        </RouterContextProvider>
      </QueryClientProvider>
    ),
    { container: requireElement("#root") },
  );
  return router;
}

afterEach(() => {
  vi.unstubAllGlobals();
});
