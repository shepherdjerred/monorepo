/**
 * Whether the window is scrolled to (or near) the bottom of the document.
 *
 * The page body is the scroll container, so this is measured against the
 * window rather than an element. Pulled out of the hook so the initial state
 * and the scroll handler cannot answer it differently: assuming pinned on mount
 * is what yanks a reader who landed part-way up a conversation — a restored
 * scroll position, or a link into the middle of one — down to the bottom on the
 * first streamed token, before they have scrolled at all.
 */
export const PINNED_BOTTOM_SLACK_PX = 120;

export function isScrolledToBottom(input: {
  innerHeight: number;
  scrollY: number;
  scrollHeight: number;
  slackPx?: number;
}): boolean {
  const slack = input.slackPx ?? PINNED_BOTTOM_SLACK_PX;
  return input.innerHeight + input.scrollY >= input.scrollHeight - slack;
}

/** Where the window is over the document, as it was last seen. */
export type ScrollPlace = {
  innerHeight: number;
  scrollY: number;
  scrollHeight: number;
};

/**
 * Whether the page should keep following its content after a scroll or a
 * change of height.
 *
 * Any move up stops it, however small. A trackpad scrolls a few pixels at a
 * time, and with only the slack to go by each new piece of an answer put the
 * reader back at the bottom before they could leave it. Coming back down to
 * the bottom starts it again.
 */
export function stillPinned(input: {
  pinned: boolean;
  before: ScrollPlace;
  now: ScrollPlace;
}): boolean {
  const { before, now } = input;
  // To the pixel, and first: content that got shorter also moves the page up.
  if (isScrolledToBottom({ ...now, slackPx: 1 })) return true;
  if (now.scrollY < before.scrollY) return false;
  const movedDown = now.scrollY > before.scrollY;
  return (input.pinned || movedDown) && isScrolledToBottom(now);
}
