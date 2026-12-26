import {
  CHRONO_FILTERS,
  DEFAULT_ACCOUNT_PREFERENCES,
  pickChoice,
} from "@shepherdjerred/orange/shared/choices.ts";
import type { EmbeddedQuery } from "@shepherdjerred/orange/shared/embedded.ts";
import { EMBEDDED_DATA_ID } from "@shepherdjerred/orange/shared/embedded.ts";
import {
  FeedKindSchema,
  type ViewerState,
} from "@shepherdjerred/orange/shared/types.ts";
import type { HnAppRouter } from "./router.ts";

type Caller = ReturnType<HnAppRouter["createCaller"]>;
type PendingQuery = Omit<EmbeddedQuery, "data"> & {
  readonly data: Promise<unknown>;
};

// Anything slower would hold up the page more than it helps.
const MAX_WAIT_MS = 100;

/** The list or thread that the page at `url` shows first. */
function pageQuery(
  caller: Caller,
  url: URL,
  viewer: ViewerState,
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
    const input = { filter };
    return { path: "feeds.chrono", input, data: caller.feeds.chrono(input) };
  }

  const kind = FeedKindSchema.safeParse(isHome ? "top" : url.pathname.slice(1));
  if (kind.success && !url.searchParams.has("page")) {
    const input = { kind: kind.data, page: 1 };
    return { path: "feeds.list", input, data: caller.feeds.list(input) };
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

async function loadEmbeddedQueries(
  caller: Caller,
  url: URL,
  deadline: Promise<null>,
): Promise<EmbeddedQuery[]> {
  const viewer = await Promise.race([caller.auth.me(), deadline]);
  if (viewer === null) return [];
  const page = pageQuery(caller, url, viewer);
  const queries = await Promise.all([
    settle(
      { path: "categories.list", input: {}, data: caller.categories.list() },
      deadline,
    ),
    page === null ? null : settle(page, deadline),
  ]);
  return [
    { path: "auth.me", input: {}, data: viewer },
    ...queries.flatMap((query) => query ?? []),
  ];
}

/** Adds the first answers to the page, which saves the browser a round trip. */
export async function embedData(
  html: string,
  caller: Caller,
  url: URL,
  deadline: Promise<null>,
): Promise<string> {
  const queries = await loadEmbeddedQueries(caller, url, deadline);
  if (queries.length === 0) return html;
  // An escaped "<" keeps story titles from closing the script element.
  const json = JSON.stringify(queries).replaceAll("<", String.raw`\u003c`);
  const block = `<script type="application/json" id="${EMBEDDED_DATA_ID}">${json}</script>`;
  return html.replace("</body>", () => `${block}</body>`);
}
