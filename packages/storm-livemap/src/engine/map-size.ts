// Keeps BlueMap drawing at the size of its container.
import type { BlueMapInnerControls } from "#src/engine/livemap-contract.ts";

const activeControls = () =>
  globalThis.bluemap?.mapViewer?.controlsManager?.controls ?? null;

const announceSize = () => {
  globalThis.dispatchEvent(new Event("resize"));
};

/**
 * BlueMap sizes its picture, its markers and its drag speed only when the
 * window resizes, so a container that changes size by itself has to say so.
 *
 * Only the controls in use hear that event. Controls that were off when the
 * size changed are told at the start of the next press, before they move the
 * map.
 */
export function keepMapSized(container: HTMLElement): () => void {
  const toldSizes = new WeakMap<BlueMapInnerControls, string>();
  let frame: number | null = null;

  const currentSize = () =>
    `${String(container.clientWidth)}x${String(container.clientHeight)}`;

  const rememberSize = () => {
    const controls = activeControls();
    if (controls !== null) {
      toldSizes.set(controls, currentSize());
    }
  };
  const announceSizeOnPress = () => {
    const controls = activeControls();
    if (controls !== null && toldSizes.get(controls) !== currentSize()) {
      announceSize();
    }
  };

  const observer = new ResizeObserver(() => {
    frame ??= requestAnimationFrame(() => {
      frame = null;
      announceSize();
    });
  });
  observer.observe(container);
  globalThis.addEventListener("resize", rememberSize);
  container.addEventListener("pointerdown", announceSizeOnPress, true);

  return () => {
    observer.disconnect();
    globalThis.removeEventListener("resize", rememberSize);
    container.removeEventListener("pointerdown", announceSizeOnPress, true);
    if (frame !== null) {
      cancelAnimationFrame(frame);
    }
  };
}
