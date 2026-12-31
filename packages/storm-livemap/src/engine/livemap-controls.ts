// Calls into BlueMap 5.31's own settings, and keeps typing away from its keys.
import type {
  BlueMapApp,
  ControlsSettings,
} from "#src/engine/livemap-contract.ts";

const TEXT_FIELDS = "input, textarea, select, [contenteditable]";

/**
 * BlueMap's key controls listen on `window` and cancel W, A, S, D, the arrows,
 * Space and Shift wherever they were typed. Call this from a `document`
 * listener, which runs first, so a form field keeps its own keys.
 */
export function keepKeysInTextField(event: KeyboardEvent): boolean {
  const inField =
    event.target instanceof Element && event.target.matches(TEXT_FIELDS);
  if (inField) {
    event.stopPropagation();
  }
  return inField;
}

export function readControlsSettings(
  app: BlueMapApp,
  previous: ControlsSettings,
): ControlsSettings {
  const controls = app.appState?.controls;
  return {
    mouseSensitivity: controls?.mouseSensitivity ?? previous.mouseSensitivity,
    invertMouse: controls?.invertMouse ?? previous.invertMouse,
    screenshotToClipboard:
      app.appState?.screenshot?.clipboard ?? previous.screenshotToClipboard,
  };
}

// BlueMap applies sensitivity and inversion to its free-flight controls only.
export function applyControlsSettings(
  app: BlueMapApp | null,
  next: Partial<ControlsSettings>,
): void {
  const controls = app?.appState?.controls;
  if (controls !== undefined) {
    controls.mouseSensitivity =
      next.mouseSensitivity ?? controls.mouseSensitivity ?? 1;
    controls.invertMouse = next.invertMouse ?? controls.invertMouse ?? false;
    app?.updateControlsSettings?.();
  }
  if (next.screenshotToClipboard !== undefined) {
    app?.setScreenshotClipboard?.(next.screenshotToClipboard);
  }
}

// BlueMap holds back tile loading while the camera moves when this is set.
export function applyPauseTileLoading(
  app: BlueMapApp | null,
  paused: boolean,
): void {
  const controls = app?.appState?.controls;
  if (controls !== undefined) {
    controls.pauseTileLoading = paused;
  }
}

export function applySuperSampling(
  app: BlueMapApp | null,
  scale: number,
): void {
  const viewer = app?.mapViewer;
  if (viewer !== undefined) {
    viewer.superSampling = scale;
    viewer.redraw?.();
  }
}

export function applyViewDistances(
  app: BlueMapApp | null,
  hires: number,
  lowres: number,
): void {
  const data = app?.mapViewer?.data;
  if (data !== undefined) {
    data.loadedHiresViewDistance = hires;
    data.loadedLowresViewDistance = lowres;
  }
  app?.mapViewer?.updateLoadedMapArea?.();
}

export function applyChunkBorders(
  app: BlueMapApp | null,
  enabled: boolean,
): void {
  app?.setChunkBorders?.(enabled);
  app?.mapViewer?.redraw?.();
}
