import { useCallback, useEffect, useState } from "react";

const KEY = "artifacts.panel.collapsed.v1";
const WIDTH_KEY = "artifacts.panel.width.v1";
/** At and below this width the panel is a bottom sheet, collapsed to start with. */
export const NARROW_QUERY = "(max-width: 900px)";

/** Default width the open panel takes on a wide screen, in pixels. */
export const PANEL_WIDTH = 360;
export const PANEL_MIN_WIDTH = 280;
export const PANEL_MAX_WIDTH = 640;
export const PANEL_INSET = 12;

export function clampPanelWidth(value: number): number {
  if (!Number.isFinite(value)) return PANEL_WIDTH;
  return Math.max(
    PANEL_MIN_WIDTH,
    Math.min(PANEL_MAX_WIDTH, Math.round(value)),
  );
}

function read(viewer: string): boolean | null {
  try {
    const value = localStorage.getItem(`${KEY}:${viewer}`);
    return value === null ? null : value === "true";
  } catch {
    return null;
  }
}

function write(viewer: string, collapsed: boolean): void {
  try {
    localStorage.setItem(`${KEY}:${viewer}`, String(collapsed));
  } catch {
    // Blocked storage just forgets the choice.
  }
}

function readWidth(): number {
  try {
    const raw = localStorage.getItem(WIDTH_KEY);
    if (raw === null) return PANEL_WIDTH;
    return clampPanelWidth(Number(raw));
  } catch {
    return PANEL_WIDTH;
  }
}

function writeWidth(width: number): void {
  try {
    localStorage.setItem(WIDTH_KEY, String(clampPanelWidth(width)));
  } catch {
    // Blocked storage just forgets the choice.
  }
}

export type PanelState = {
  readonly collapsed: boolean;
  readonly width: number;
  readonly toggle: () => void;
  readonly expand: () => void;
  readonly collapse: () => void;
  readonly setWidth: (width: number) => void;
  readonly resetWidth: () => void;
};

/**
 * Whether the comments panel is collapsed, remembered per viewer ("board" or
 * "focused"), and its user-resized width. With nothing stored it starts open,
 * except on a narrow screen where it is a bottom sheet and starts collapsed.
 */
export function usePanelState(viewer: string): PanelState {
  const [collapsed, setCollapsed] = useState(
    () => read(viewer) ?? globalThis.matchMedia(NARROW_QUERY).matches,
  );
  const [width, setWidthState] = useState<number>(() => readWidth());

  const set = useCallback(
    (next: boolean) => {
      setCollapsed(next);
      write(viewer, next);
    },
    [viewer],
  );

  const setWidth = useCallback((next: number) => {
    const clamped = clampPanelWidth(next);
    setWidthState(clamped);
    writeWidth(clamped);
  }, []);

  const resetWidth = useCallback(() => {
    setWidthState(PANEL_WIDTH);
    writeWidth(PANEL_WIDTH);
  }, []);

  return {
    collapsed,
    width,
    toggle: useCallback(() => {
      set(!collapsed);
    }, [set, collapsed]),
    expand: useCallback(() => {
      set(false);
    }, [set]),
    collapse: useCallback(() => {
      set(true);
    }, [set]),
    setWidth,
    resetWidth,
  };
}

/**
 * Publishes the clearance as `--ar-inset-right` so the stylesheets can keep
 * pills and the viewer out from under the open panel; cleared on leaving.
 */
export function usePanelInset(inset: number): void {
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--ar-inset-right", `${String(inset)}px`);
    return () => {
      root.style.removeProperty("--ar-inset-right");
    };
  }, [inset]);
}
