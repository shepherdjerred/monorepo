/**
 * Whether a keydown belongs to an input method editor's composition. The
 * Enter (and arrows) that pick and confirm a Japanese, Chinese or Korean
 * conversion must not submit or act.
 *
 * Safari delivers `compositionend` before the confirming keydown, clearing
 * `isComposing` too early, so a keydown within 50 ms of the last
 * composition end also counts. Event timestamps, not wall-clock reads, keep
 * that window immune to a blocked main thread.
 */
let lastCompositionEnd: number | undefined;

if (typeof document !== "undefined") {
  document.addEventListener(
    "compositionend",
    (event) => {
      lastCompositionEnd = event.timeStamp;
    },
    { capture: true },
  );
}

/** The window after `compositionend` in which a keydown still confirms it. */
const SAFARI_WINDOW_MS = 50;

export function isComposing(
  event: Pick<KeyboardEvent, "isComposing" | "timeStamp">,
): boolean {
  return (
    event.isComposing ||
    (lastCompositionEnd !== undefined &&
      Math.abs(event.timeStamp - lastCompositionEnd) < SAFARI_WINDOW_MS)
  );
}
