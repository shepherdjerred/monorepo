import type { ActiveBranchEntry } from "@shepherdjerred/iris-protocol/branch";
import type {
  FilePart,
  UiWidgetPart,
} from "@shepherdjerred/iris-protocol/messages";
import type { UiHostAction } from "@shepherdjerred/iris-protocol/ui-nodes";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { isHtmlAttachment } from "#src/sync/uploads.ts";
import { useLatestRef } from "#src/sync/use-latest-ref.ts";
import { runSyncViewTransition } from "#src/sync/view-transitions.ts";

export const WORKBENCH_WIDTH_STORAGE_KEY = "iris.workbenchWidthPx";
export const WORKBENCH_MIN_WIDTH = 360;
const WORKBENCH_MAX_CAP = 920;
const WORKBENCH_DEFAULT_WIDTH = 520;
const DESKTOP_BREAKPOINT_QUERY = "(min-width: 960px)";
const WORKBENCH_VT = { types: ["workbench-toggle"] } as const;

export type HtmlArtifactRevision = {
  readonly sessionId: string;
  readonly part: FilePart;
  readonly messageId: string;
  readonly title: string;
  readonly createdAt: string;
};

export type WorkbenchPayload =
  | {
      readonly kind: "html_preview";
      readonly sessionId: string;
      readonly part: FilePart;
      readonly title: string;
      readonly revisions?: readonly HtmlArtifactRevision[];
    }
  | {
      readonly kind: "ui_widget";
      readonly sessionId: string;
      readonly messageId: string;
      readonly part: UiWidgetPart;
      readonly title: string;
      readonly onHostAction: (widgetId: string, action: UiHostAction) => void;
    }
  | {
      readonly kind: "browser_live";
      readonly initialTabId?: string;
    }
  | {
      readonly kind: "tool_log";
      readonly sessionId: string;
      readonly blobRef: string;
      readonly title: string;
      readonly truncatedBytes?: number;
    }
  | {
      readonly kind: "scratch_files";
      readonly sessionId: string;
      readonly title: string;
      readonly initialPath?: string;
    }
  | {
      readonly kind: "research_progress";
      readonly sessionId: string;
      readonly title: string;
    }
  | {
      readonly kind: "session_plan";
      readonly sessionId: string;
      readonly title: string;
    }
  | {
      readonly kind: "document_preview";
      readonly sessionId: string;
      readonly part: FilePart;
      readonly title: string;
    }
  | {
      readonly kind: "obsidian_diff";
      readonly title: string;
      readonly vaultLabel: string;
      readonly relativePath: string;
      readonly mode: string;
      readonly existed: boolean;
      readonly previousBytes: number;
      readonly newBytes: number;
      readonly reason: string;
      readonly contentPreview: string;
      readonly truncated: boolean;
    };

export type WorkbenchContextValue = {
  readonly item: WorkbenchPayload | null;
  readonly widthPx: number;
  readonly maxWidthPx: number;
  readonly isDesktop: boolean;
  readonly hasKvm: boolean;
  readonly openWorkbench: (payload: WorkbenchPayload) => void;
  readonly closeWorkbench: () => void;
  readonly setWidthPx: (nextWidthPx: number) => void;
  readonly openKvm: () => void;
};

export function getMaxWorkbenchWidth(): number {
  const innerWidth =
    typeof globalThis.innerWidth === "number" && globalThis.innerWidth > 0
      ? globalThis.innerWidth
      : 1440;
  return Math.max(
    WORKBENCH_MIN_WIDTH,
    Math.min(WORKBENCH_MAX_CAP, Math.floor(innerWidth * 0.6)),
  );
}

export function clampWorkbenchWidth(px: number, maxWidthPx?: number): number {
  const max = maxWidthPx ?? getMaxWorkbenchWidth();
  if (!Number.isFinite(px)) return Math.min(WORKBENCH_DEFAULT_WIDTH, max);
  return Math.max(WORKBENCH_MIN_WIDTH, Math.min(max, Math.round(px)));
}

function readStoredWidth(): number {
  try {
    const raw = globalThis.localStorage.getItem(WORKBENCH_WIDTH_STORAGE_KEY);
    if (raw !== null) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) return clampWorkbenchWidth(parsed);
    }
  } catch {
    // Ignore storage access errors.
  }
  return clampWorkbenchWidth(WORKBENCH_DEFAULT_WIDTH);
}

function readDesktopMatch(): boolean {
  if (typeof globalThis.matchMedia !== "function") return true;
  return globalThis.matchMedia(DESKTOP_BREAKPOINT_QUERY).matches;
}

export function getWorkbenchTitle(item: WorkbenchPayload): string {
  if (item.kind === "browser_live") return "Live Browser";
  return item.title;
}

export function collectHtmlRevisions(
  sessionId: string,
  entries: readonly ActiveBranchEntry[],
): readonly HtmlArtifactRevision[] {
  const out: HtmlArtifactRevision[] = [];
  for (const { message } of entries) {
    for (const part of message.parts) {
      if (part.type === "file" && isHtmlAttachment(part.mediaType, part.name)) {
        out.push({
          sessionId,
          part,
          messageId: message.id,
          title: part.caption ?? part.name,
          createdAt: message.createdAt,
        });
      }
    }
  }
  return out;
}

const noop = () => {
  // No-op outside WorkbenchProvider.
};

const DEFAULT_WORKBENCH_CONTEXT: WorkbenchContextValue = {
  item: null,
  widthPx: WORKBENCH_DEFAULT_WIDTH,
  maxWidthPx: WORKBENCH_MAX_CAP,
  isDesktop: true,
  hasKvm: false,
  openWorkbench: noop,
  closeWorkbench: noop,
  setWidthPx: noop,
  openKvm: noop,
};

const WorkbenchContext = createContext<WorkbenchContextValue>(
  DEFAULT_WORKBENCH_CONTEXT,
);

export function WorkbenchProvider({
  onOpenKvm,
  hasKvm,
  children,
}: {
  readonly onOpenKvm: () => void;
  readonly hasKvm: boolean;
  readonly children: ReactNode;
}) {
  const [item, setItem] = useState<WorkbenchPayload | null>(null);
  const [maxWidthPx, setMaxWidthPx] = useState<number>(getMaxWorkbenchWidth);
  const [widthPx, setWidthState] = useState<number>(readStoredWidth);
  const [isDesktop, setIsDesktop] = useState<boolean>(readDesktopMatch);

  const openKvmRef = useLatestRef(onOpenKvm);
  const isDesktopRef = useLatestRef(isDesktop);

  useEffect(() => {
    if (typeof globalThis.matchMedia !== "function") return;
    const mql = globalThis.matchMedia(DESKTOP_BREAKPOINT_QUERY);
    const onChange = (event: MediaQueryListEvent) => {
      setIsDesktop(event.matches);
    };
    mql.addEventListener("change", onChange);
    return () => {
      mql.removeEventListener("change", onChange);
    };
  }, []);

  useEffect(() => {
    const onResize = () => {
      const nextMax = getMaxWorkbenchWidth();
      setMaxWidthPx(nextMax);
      setWidthState((prev) => clampWorkbenchWidth(prev, nextMax));
    };
    globalThis.addEventListener("resize", onResize);
    return () => {
      globalThis.removeEventListener("resize", onResize);
    };
  }, []);

  const setWidthPx = useCallback((next: number) => {
    const clamped = clampWorkbenchWidth(next);
    setWidthState(clamped);
    try {
      globalThis.localStorage.setItem(
        WORKBENCH_WIDTH_STORAGE_KEY,
        String(clamped),
      );
    } catch {
      // Ignore storage quota restrictions.
    }
  }, []);

  const updateItem = useCallback(
    (next: WorkbenchPayload | null) => {
      const apply = () => {
        setItem(next);
      };
      if (isDesktopRef.current) runSyncViewTransition(apply, WORKBENCH_VT);
      else apply();
    },
    [isDesktopRef],
  );

  const closeWorkbench = useCallback(() => {
    updateItem(null);
  }, [updateItem]);

  const openKvm = useCallback(() => {
    openKvmRef.current();
  }, [openKvmRef]);

  const value = useMemo<WorkbenchContextValue>(
    () => ({
      item,
      widthPx,
      maxWidthPx,
      isDesktop,
      hasKvm,
      openWorkbench: updateItem,
      closeWorkbench,
      setWidthPx,
      openKvm,
    }),
    [
      item,
      widthPx,
      maxWidthPx,
      isDesktop,
      hasKvm,
      updateItem,
      closeWorkbench,
      setWidthPx,
      openKvm,
    ],
  );

  return (
    <WorkbenchContext.Provider value={value}>
      {children}
    </WorkbenchContext.Provider>
  );
}

export function useWorkbench(): WorkbenchContextValue {
  return useContext(WorkbenchContext);
}

export function usePageVisible(): boolean {
  const [visible, setVisible] = useState(
    () => typeof document === "undefined" || !document.hidden,
  );
  useEffect(() => {
    const onChange = () => {
      setVisible(!document.hidden);
    };
    document.addEventListener("visibilitychange", onChange);
    return () => {
      document.removeEventListener("visibilitychange", onChange);
    };
  }, []);
  return visible;
}

export function useWorkbenchResizer() {
  const { widthPx, maxWidthPx, setWidthPx } = useWorkbench();
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{
    readonly id: number;
    readonly x: number;
    readonly w: number;
  } | null>(null);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { id: event.pointerId, x: event.clientX, w: widthPx };
    setDragging(true);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const active = dragRef.current;
    if (active !== null && active.id === event.pointerId) {
      setWidthPx(active.w + (active.x - event.clientX));
    }
  };
  const onPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    const active = dragRef.current;
    if (active === null || active.id !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    dragRef.current = null;
    setDragging(false);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 64 : 24;
    const targets: Readonly<Record<string, number>> = {
      ArrowLeft: widthPx + step,
      ArrowRight: widthPx - step,
      Home: WORKBENCH_MIN_WIDTH,
      End: maxWidthPx,
    };
    const next = targets[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setWidthPx(next);
  };

  return {
    dragging,
    resizerProps: {
      role: "separator" as const,
      "aria-orientation": "vertical" as const,
      "aria-label": "Resize workbench panel",
      "aria-valuemin": WORKBENCH_MIN_WIDTH,
      "aria-valuemax": maxWidthPx,
      "aria-valuenow": widthPx,
      tabIndex: 0,
      "data-dragging": dragging ? "true" : "false",
      onPointerDown,
      onPointerMove,
      onPointerUp: onPointerEnd,
      onPointerCancel: onPointerEnd,
      onKeyDown,
    },
  };
}

export type BrowserShotResult =
  | { readonly kind: "image"; readonly blob: Blob }
  | { readonly kind: "locked" }
  | { readonly kind: "gone" };

export async function fetchBrowserTabShot(
  tabId: string,
  signal: AbortSignal,
): Promise<BrowserShotResult> {
  const res = await fetch(
    `/api/browser/tabs/${encodeURIComponent(tabId)}/screenshot`,
    { signal, cache: "no-store" },
  );
  if (res.status === 423) return { kind: "locked" };
  if (res.status === 404) return { kind: "gone" };
  if (!res.ok) {
    throw new Error(`Browser preview unavailable (${String(res.status)})`);
  }
  return { kind: "image", blob: await res.blob() };
}
