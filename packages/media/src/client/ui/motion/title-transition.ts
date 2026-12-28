import {
  createContext,
  useContext,
  useSyncExternalStore,
  type MouseEvent,
} from "react";
import { flushSync } from "react-dom";
import { z } from "zod";
import {
  useLocation,
  useResolvedPath,
  type DataRouter,
  type Location,
  type To,
} from "react-router";

/**
 * Where on a page a list of titles sits: its label. Two lists can hold the
 * same title (one both trending and new), and only the card the reader opened
 * may carry the transition name, so a card is told apart by its list as well
 * as by its title.
 */
export const PosterPlace = createContext("");

/**
 * What a card tells the title page it opens, in the link's state: its
 * poster, so the page can show it from the first frame while the title is
 * still being read. The transition carries the poster to wherever the page
 * has one at that moment, and a skeleton block would be a poster-shaped
 * hole.
 */
const OpenedPosterSchema = z.object({
  openedPoster: z.object({ path: z.string().nullable(), title: z.string() }),
});

export type OpenedPoster = z.infer<typeof OpenedPosterSchema>["openedPoster"];

/** The poster of the card the reader came from, if they came from one. */
export function useOpenedPoster(): OpenedPoster | null {
  const parsed = OpenedPosterSchema.safeParse(useLocation().state);
  return parsed.success ? parsed.data.openedPoster : null;
}

type OpenedCard = {
  readonly cardKey: string;
  readonly targetPathname: string;
};

type ActiveTitleTransition = {
  /** History entry key of the list or calendar page holding the card. */
  readonly listEntryKey: string;
  /** Which card on that page carries the poster: `${place}\n${targetPathname}`. */
  readonly cardKey: string;
  /** Pathname of the title page whose hero poster carries the poster. */
  readonly titlePathname: string;
};

/**
 * The card opened from each history entry, by the router's key for the entry:
 * where the card is and which title it opens. Every entry keeps its own, so
 * going back through several title visits finds each list's own card, not
 * the last one clicked anywhere.
 */
const openedFrom = new Map<string, OpenedCard>();

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

let activeTransition: ActiveTitleTransition | null = null;
const transitionListeners = new Set<() => void>();

function subscribeActiveTransition(listener: () => void): () => void {
  transitionListeners.add(listener);
  return () => {
    transitionListeners.delete(listener);
  };
}

function setActiveTransition(next: ActiveTitleTransition | null): void {
  if (activeTransition === next) return;
  activeTransition = next;
  for (const listener of transitionListeners) {
    listener();
  }
}

/**
 * Whether the poster may move from a card to the title page and back. A
 * browser without view transitions (they are Baseline newly available) still
 * opens the title, instantly, and a reader who asked for less motion gets no
 * motion.
 */
function mayAnimate(): boolean {
  if (
    !("document" in globalThis) ||
    typeof globalThis.document.startViewTransition !== "function"
  ) {
    return false;
  }
  if (
    typeof globalThis.matchMedia === "function" &&
    globalThis.matchMedia(REDUCED_MOTION).matches
  ) {
    return false;
  }
  return true;
}

function isPlainClick(event: MouseEvent): boolean {
  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

function matchTitleTransition(
  prevLocation: Location,
  nextLocation: Location,
): ActiveTitleTransition | null {
  const forward = openedFrom.get(prevLocation.key);
  if (
    forward !== undefined &&
    forward.targetPathname === nextLocation.pathname
  ) {
    return {
      listEntryKey: prevLocation.key,
      cardKey: forward.cardKey,
      titlePathname: nextLocation.pathname,
    };
  }
  const back = openedFrom.get(nextLocation.key);
  if (back !== undefined && back.targetPathname === prevLocation.pathname) {
    return {
      listEntryKey: nextLocation.key,
      cardKey: back.cardKey,
      titlePathname: prevLocation.pathname,
    };
  }
  return null;
}

async function settleTransition(
  vt: ViewTransition,
  onDone: () => void,
): Promise<void> {
  // A skipped transition (hidden tab, rapid navigation, or duplicate name)
  // rejects `ready`; await both inside try/catch so neither surfaces as an
  // unhandled rejection.
  try {
    await vt.ready;
  } catch {
    // Transition skipped before animating.
  }
  try {
    await vt.finished;
  } catch {
    // Transition aborted.
  } finally {
    onDone();
  }
}

/**
 * Coordinates poster view transitions across a data router's navigations —
 * both forward from a card to its title page and back via browser Back,
 * Forward, or the page's Back link — using `document.startViewTransition`
 * and `flushSync`.
 */
export function withTitleTransitions<R extends DataRouter>(router: R): R {
  const originalSubscribe = router.subscribe.bind(router);
  let activeVt: ViewTransition | null = null;
  let transitionSeq = 0;

  router.subscribe = (listener) => {
    let prevLocation = router.state.location;
    return originalSubscribe((nextState, opts) => {
      const nextLocation = nextState.location;
      if (nextLocation.key === prevLocation.key) {
        listener(nextState, opts);
        return;
      }
      const match = matchTitleTransition(prevLocation, nextLocation);
      prevLocation = nextLocation;

      if (activeVt !== null) {
        activeVt.skipTransition();
        activeVt = null;
      }
      transitionSeq += 1;
      const seq = transitionSeq;

      if (match === null || !mayAnimate()) {
        setActiveTransition(null);
        listener(nextState, opts);
        return;
      }

      flushSync(() => {
        setActiveTransition(match);
      });
      const vt = globalThis.document.startViewTransition(() => {
        listener(nextState, { ...opts, flushSync: true });
      });
      activeVt = vt;
      void settleTransition(vt, () => {
        if (transitionSeq !== seq) return;
        activeVt = null;
        flushSync(() => {
          setActiveTransition(null);
        });
      });
    });
  };

  return router;
}

/**
 * What a link from a poster to a title page needs to carry the poster
 * across: `link`, props for the link itself, and `carries` for the poster,
 * true only on the card the reader opened from this history entry and only
 * while the transition runs. The browser takes the one element with the
 * transition's name from each page, so a second card with the name would end
 * the transition before it began.
 *
 * Going back to the list uses the entry remembered in `openedFrom`, so the
 * card that carries the name is the one opened from the entry being returned
 * to.
 *
 * `place` names a card that has no list around it (a release in the
 * calendar) among the cards of its page.
 */
export function useOpensTitle(to: To, poster: OpenedPoster, place?: string) {
  const listed = useContext(PosterPlace);
  const entry = useLocation().key;
  const targetPathname = useResolvedPath(to).pathname;
  const key = `${place ?? listed}\n${targetPathname}`;
  const carries = useSyncExternalStore(
    subscribeActiveTransition,
    () =>
      activeTransition?.listEntryKey === entry &&
      activeTransition.cardKey === key,
    () => false,
  );
  return {
    carries,
    link: {
      state: { openedPoster: poster },
      onClick: (event: MouseEvent) => {
        if (!isPlainClick(event)) return;
        openedFrom.set(entry, { cardKey: key, targetPathname });
      },
    },
  };
}

/**
 * Whether the title page's poster carries the name: while a transition runs
 * between this title page and the list entry that opened it.
 */
export function useHeroPosterCarries(): boolean {
  const location = useLocation();
  return useSyncExternalStore(
    subscribeActiveTransition,
    () =>
      activeTransition?.titlePathname === location.pathname &&
      activeTransition.listEntryKey !== location.key,
    () => false,
  );
}
