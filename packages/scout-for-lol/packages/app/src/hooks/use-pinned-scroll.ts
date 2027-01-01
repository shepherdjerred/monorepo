import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import {
  isScrolledToBottom,
  stillPinned,
  type ScrollPlace,
} from "#src/lib/pinned-scroll.ts";

/**
 * Follow the bottom of the page only while the reader is already there.
 *
 * The page body is the scroll container — RootLayout stacks min-h-screen flex
 * columns with no overflow of their own — so pinning is measured against the
 * window. A reader who scrolls up to re-read is never yanked back down by the
 * next streamed token; scrolling back to the bottom re-pins.
 *
 * `content` is what the page follows: the page scrolls when its identity
 * changes and at no other time, so pass something memoized. `pinned` is false
 * once the reader has scrolled up, which is when to offer a way back.
 */
export function usePinnedScroll(content: unknown): {
  pinned: boolean;
  scrollToBottom: () => void;
} {
  const [reader] = useState(() => watchReader(content));
  const pinned = useSyncExternalStore(reader.subscribe, reader.pinned);
  // Layout, not passive: the height is measured before a passive effect runs,
  // and a long piece of text would look like the reader had left the bottom.
  useLayoutEffect(() => {
    reader.follow(content);
  }, [content, reader]);
  return { pinned, scrollToBottom: reader.jump };
}

function scrollPlace(): ScrollPlace {
  return {
    innerHeight: window.innerHeight,
    scrollY: window.scrollY,
    scrollHeight: document.documentElement.scrollHeight,
  };
}

/** Whether the reader is at the bottom, and keeping them there. */
function watchReader(content: unknown) {
  let followed = content;
  let before = scrollPlace();
  let pinned = isScrolledToBottom(before);
  // On the way down because they asked to be, so not at the bottom yet.
  let jumping = false;
  let notify: (() => void) | undefined;
  return {
    pinned: () => pinned,
    follow: (next: unknown): void => {
      // Not what the page opened with: browser scroll restoration and links
      // into the middle of a conversation both arrive already scrolled away.
      if (followed === next) return;
      followed = next;
      if (!pinned) return;
      // The reader may have moved up since the last scroll event. Jumping now
      // would undo that before it was ever noticed. Content that got shorter
      // moves the page up too, and leaves it exactly at the bottom.
      const now = scrollPlace();
      const movedUp = now.scrollY < before.scrollY;
      if (movedUp && !isScrolledToBottom({ ...now, slackPx: 1 })) return;
      // `auto`, not `smooth`: per-token smooth scrolling restarts the
      // animation on every delta and janks the whole stream.
      scrollDocumentToBottom("auto");
      before = scrollPlace();
    },
    // Smooth, unlike `follow`: one deliberate move. Text that arrives on the
    // way is followed, or the reader would land where the bottom used to be.
    jump: (): void => {
      before = scrollPlace();
      pinned = true;
      jumping = true;
      notify?.();
      scrollDocumentToBottom("smooth");
    },
    subscribe: (onChange: () => void): (() => void) => {
      before = scrollPlace();
      pinned = isScrolledToBottom(before);
      const measure = (): void => {
        const now = scrollPlace();
        const still = stillPinned({ pinned, before, now });
        const arrived = isScrolledToBottom({ ...now, slackPx: 1 });
        jumping = jumping && !arrived && now.scrollY >= before.scrollY;
        pinned = still || jumping;
        before = now;
        onChange();
      };
      notify = onChange;
      window.addEventListener("scroll", measure, { passive: true });
      // Explore changes the document's height without necessarily scrolling
      // it: switching from a long conversation to a short one leaves `scrollY`
      // where it was, so no scroll event fires even though the whole page may
      // now fit. Without this the pill would linger on a page already at its
      // bottom.
      const observer = new ResizeObserver(measure);
      observer.observe(document.documentElement);
      return () => {
        window.removeEventListener("scroll", measure);
        observer.disconnect();
      };
    },
  };
}

/**
 * The document, never an anchor element inside the transcript.
 *
 * Following the stream used to `scrollIntoView` an anchor at the end of the
 * transcript. That anchor sits above the sticky composer, so aligning it with
 * the viewport bottom stops a few pixels short of the document's — harmless
 * against the pinned slack, but it meant the two ways of reaching the bottom
 * disagreed about where the bottom was. One target for both, and the page no
 * longer needs an empty node in the transcript to aim at.
 */
function scrollDocumentToBottom(behavior: ScrollBehavior): void {
  window.scrollTo({
    top: document.documentElement.scrollHeight,
    behavior,
  });
}
