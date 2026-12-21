import type { listRestore } from "#client/data/list-restore.ts";

export type Anchor = NonNullable<
  NonNullable<ReturnType<typeof listRestore.read>>["anchor"]
>;

const gestures = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
const settledFrames = 12;
const revealEvery = 10;
const frameBudget = 900;

/** The first row on screen and how far below the viewport's top it starts. */
export function visibleAnchor(list: HTMLUListElement): Anchor | undefined {
  for (const row of list.children) {
    const { top, bottom } = row.getBoundingClientRect();
    const identifier =
      row.querySelector<HTMLElement>("[data-issue-row]")?.dataset["issueRow"];
    if (identifier !== undefined && bottom > 0) {
      return { identifier, top };
    }
  }
  return undefined;
}

/**
 * Put a row back where it sat in the viewport. Row heights are only known
 * once rendered and pages arrive one by one, so the scroll is corrected each
 * frame until the row has held its place, or the reader takes over.
 */
export function holdAnchor(
  list: HTMLUListElement,
  anchor: Anchor,
  steps: { reveal: () => void; waiting: () => boolean; done: () => void },
) {
  let frame = 0;
  let frames = 0;
  let steady = 0;
  const cancel = () => {
    cancelAnimationFrame(frame);
    for (const gesture of gestures) {
      globalThis.removeEventListener(gesture, stop);
    }
  };
  function stop() {
    cancel();
    steps.done();
  }
  const tick = () => {
    frames += 1;
    const row = list
      .querySelector(`[data-issue-row="${CSS.escape(anchor.identifier)}"]`)
      ?.closest("li");
    if (row == null) {
      steady = 0;
      // Not rendered: scroll its index into the window, then let that land.
      if (frames % revealEvery === 1) {
        steps.reveal();
      }
    } else {
      const drift = row.getBoundingClientRect().top - anchor.top;
      const before = globalThis.scrollY;
      if (Math.abs(drift) >= 0.5) {
        globalThis.scrollBy(0, drift);
      }
      // At the end of the page the row can go no further; that is settled too.
      steady = globalThis.scrollY === before ? steady + 1 : 0;
    }
    // A row that never appears was deleted meanwhile; stop looking for it.
    if ((steady >= settledFrames && !steps.waiting()) || frames > frameBudget) {
      stop();
      return;
    }
    frame = requestAnimationFrame(tick);
  };
  for (const gesture of gestures) {
    globalThis.addEventListener(gesture, stop, { passive: true });
  }
  frame = requestAnimationFrame(tick);
  return cancel;
}
