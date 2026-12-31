import {
  CHRONO_FILTERS,
  DEFAULT_ACCOUNT_PREFERENCES,
  pickChoice,
} from "@shepherdjerred/orange/shared/choices.ts";
import type {
  EmbeddedPayload,
  EmbeddedQuery,
} from "@shepherdjerred/orange/shared/embedded.ts";
import { EMBEDDED_DATA_ID } from "@shepherdjerred/orange/shared/embedded.ts";
import { sanitizeTimeZone } from "@shepherdjerred/orange/shared/timezone.ts";
import {
  FeedKindSchema,
  type ViewerState,
} from "@shepherdjerred/orange/shared/types.ts";
import type { HnAppRouter } from "./router.ts";

export type RouteRenderer = (input: {
  readonly url: string;
  readonly queries: readonly EmbeddedQuery[];
  readonly renderedAt: number;
  readonly timeZone?: string | undefined;
}) => Promise<string>;

type Caller = ReturnType<HnAppRouter["createCaller"]>;
type PendingQuery = Omit<EmbeddedQuery, "data"> & {
  readonly data: Promise<unknown>;
};

// Anything slower would hold up the page more than it helps.
const MAX_WAIT_MS = 100;
const ROOT_PLACEHOLDER = '<div id="root"></div>';
const HOISTED_TITLE_RE = /^<title>[\s\S]*?<\/title>/u;
const HEAD_TITLE_RE = /<title>[\s\S]*?<\/title>/u;

function parsePositivePage(raw: string | null): number | null {
  if (raw === null) return 1;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 50
    ? parsed
    : null;
}

/** The list or thread that the page at `url` shows first. */
function pageQuery(
  caller: Caller,
  url: URL,
  viewer: ViewerState,
  timeZone: string,
): PendingQuery | null {
  const preferences =
    viewer.account?.preferences ?? DEFAULT_ACCOUNT_PREFERENCES;
  const isHome = url.pathname === "/";

  if (
    url.pathname === "/chrono" ||
    (isHome && preferences.defaultHome === "chrono")
  ) {
    const asked = isHome ? null : url.searchParams.get("filter");
    const filter =
      pickChoice(CHRONO_FILTERS, asked) ?? preferences.chronoFilter;
    const input = { filter, timeZone };
    return { path: "feeds.chrono", input, data: caller.feeds.chrono(input) };
  }

  const kind = FeedKindSchema.safeParse(isHome ? "top" : url.pathname.slice(1));
  if (kind.success) {
    const page = isHome ? 1 : parsePositivePage(url.searchParams.get("page"));
    if (page !== null) {
      const input = { kind: kind.data, page };
      return { path: "feeds.list", input, data: caller.feeds.list(input) };
    }
  }

  const itemId = /^\/item\/(\d{1,12})$/u.exec(url.pathname)?.[1];
  if (itemId !== undefined && Number(itemId) > 0) {
    const input = { id: Number(itemId) };
    return { path: "items.detail", input, data: caller.items.detail(input) };
  }
  return null;
}

/** Starts the one time limit for everything the page waits for. */
export async function startDeadline(): Promise<null> {
  await Bun.sleep(MAX_WAIT_MS);
  return null;
}

/** Null when the answer fails or is late. The browser then asks for it. */
async function settle(
  query: PendingQuery,
  deadline: Promise<null>,
): Promise<EmbeddedQuery | null> {
  const answer = async () => {
    try {
      return { ...query, data: await query.data };
    } catch {
      return null;
    }
  };
  return Promise.race([answer(), deadline]);
}

async function loadEmbeddedQueries(params: {
  readonly caller: Caller;
  readonly url: URL;
  readonly deadline: Promise<null>;
  readonly timeZone: string;
}): Promise<{
  readonly queries: readonly EmbeddedQuery[];
  readonly hasPageData: boolean;
}> {
  const { caller, url, deadline, timeZone } = params;
  const viewer = await Promise.race([caller.auth.me(), deadline]);
  if (viewer === null) return { queries: [], hasPageData: false };
  const page = pageQuery(caller, url, viewer, timeZone);
  const [categories, settledPage] = await Promise.all([
    settle(
      { path: "categories.list", input: {}, data: caller.categories.list() },
      deadline,
    ),
    page === null ? null : settle(page, deadline),
  ]);
  const queries: EmbeddedQuery[] = [
    { path: "auth.me", input: {}, data: viewer },
    ...(categories === null ? [] : [categories]),
    ...(settledPage === null ? [] : [settledPage]),
  ];
  return { queries, hasPageData: settledPage !== null };
}

export type EmbeddedPageResult = {
  readonly html: string;
  readonly didSsr: boolean;
};

/**
 * Adds the first answers to the page (saving a browser round trip) and, when
 * the route's primary data is ready, server-renders the React tree into `#root`
 * so the browser paints real content before JavaScript boots.
 */
export async function embedData(input: {
  readonly html: string;
  readonly caller: Caller;
  readonly url: URL;
  readonly deadline: Promise<null>;
  readonly timeZone?: string | undefined;
  readonly renderRoute?: RouteRenderer | undefined;
  readonly onSsrError?: ((error: unknown) => void) | undefined;
}): Promise<EmbeddedPageResult> {
  const { html, caller, url, deadline, renderRoute, onSsrError } = input;
  const timeZone = sanitizeTimeZone(input.timeZone);
  const { queries, hasPageData } = await loadEmbeddedQueries({
    caller,
    url,
    deadline,
    timeZone,
  });
  if (queries.length === 0) return { html, didSsr: false };

  const renderedAt = Date.now();
  let outputHtml = html;
  let didSsr = false;

  if (
    renderRoute !== undefined &&
    hasPageData &&
    html.includes(ROOT_PLACEHOLDER)
  ) {
    try {
      const routeUrl = `${url.pathname}${url.search}`;
      const appHtml = await renderRoute({
        url: routeUrl,
        queries,
        renderedAt,
        timeZone,
      });
      const titleMatch = HOISTED_TITLE_RE.exec(appHtml);
      const bodyHtml =
        titleMatch === null ? appHtml : appHtml.slice(titleMatch[0].length);
      if (titleMatch !== null) {
        outputHtml = outputHtml.replace(HEAD_TITLE_RE, () => titleMatch[0]);
      }
      outputHtml = outputHtml.replace(
        ROOT_PLACEHOLDER,
        () => `<div id="root">${bodyHtml}</div>`,
      );
      didSsr = true;
    } catch (error) {
      // Fall back cleanly to the empty SPA shell; client rendering still works.
      onSsrError?.(error);
    }
  }

  const payload: EmbeddedPayload = { renderedAt, timeZone, queries };
  // An escaped "<" keeps story titles from closing the script element.
  const json = JSON.stringify(payload).replaceAll("<", String.raw`\u003c`);
  const block = `<script type="application/json" id="${EMBEDDED_DATA_ID}">${json}</script>`;
  return {
    html: outputHtml.replace("</body>", () => `${block}</body>`),
    didSsr,
  };
}
