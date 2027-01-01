import type { SessionMeta } from "@shepherdjerred/iris-protocol/sessions";
import { useCallback, useState } from "react";
import { announceStatus } from "#src/sync/announcer.ts";

const SIDEBAR_COLLAPSED_KEY = "iris.sidebarCollapsed";
const SIDEBAR_WIDTH_KEY = "iris.sidebarWidth";

export const SIDEBAR_WIDTH_DEFAULT = 260;
export const SIDEBAR_WIDTH_MIN = 200;
export const SIDEBAR_WIDTH_MAX = 420;

export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return SIDEBAR_WIDTH_DEFAULT;
  return Math.min(
    SIDEBAR_WIDTH_MAX,
    Math.max(SIDEBAR_WIDTH_MIN, Math.round(width)),
  );
}

export function resolveSidebarResizeKey(
  key: string,
  width: number,
  shiftKey: boolean,
): number | "reset" | null {
  const step = shiftKey ? 4 : 16;
  switch (key) {
    case "ArrowLeft":
      return clampSidebarWidth(width - step);
    case "ArrowRight":
      return clampSidebarWidth(width + step);
    case "Home":
      return SIDEBAR_WIDTH_MIN;
    case "End":
      return SIDEBAR_WIDTH_MAX;
    case "Enter":
      return "reset";
    default:
      return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    globalThis.localStorage.setItem(key, value);
  } catch (error: unknown) {
    console.warn(`[iris] Could not persist ${key} to localStorage:`, error);
  }
}

function readSidebarWidth(): number {
  try {
    const raw = globalThis.localStorage.getItem(SIDEBAR_WIDTH_KEY);
    if (raw === null) return SIDEBAR_WIDTH_DEFAULT;
    const parsed = Number(raw);
    return Number.isFinite(parsed)
      ? clampSidebarWidth(parsed)
      : SIDEBAR_WIDTH_DEFAULT;
  } catch {
    return SIDEBAR_WIDTH_DEFAULT;
  }
}

function readSidebarCollapsed(): boolean {
  try {
    return globalThis.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "true";
  } catch {
    return false;
  }
}

export function useShellModalState() {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] =
    useState(readSidebarCollapsed);
  const [sidebarWidth, setSidebarWidthState] = useState(readSidebarWidth);
  const [sidebarResizing, setSidebarResizing] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [approvalsOpen, setApprovalsOpen] = useState(false);
  const [targetApprovalId, setTargetApprovalId] = useState<string | null>(null);
  const [kvmOpen, setKvmOpen] = useState(false);
  const [kvmRestoreNonce, setKvmRestoreNonce] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  const [usageExpandGlobal, setUsageExpandGlobal] = useState(false);
  const [renamingSession, setRenamingSession] = useState<SessionMeta | null>(
    null,
  );
  const [deletingSession, setDeletingSession] = useState<SessionMeta | null>(
    null,
  );
  const [taggingSessionId, setTaggingSessionId] = useState<string | null>(null);
  const [manageTagsOpen, setManageTagsOpen] = useState(false);
  const [selectedTagIds, setSelectedTagIds] = useState<readonly string[]>([]);

  const toggleTagFilter = useCallback((tagId: string) => {
    setSelectedTagIds((prev) =>
      prev.includes(tagId)
        ? prev.filter((id) => id !== tagId)
        : [...prev, tagId],
    );
  }, []);

  const clearTagFilter = useCallback(() => {
    setSelectedTagIds([]);
  }, []);

  const toggleSidebarCollapsed = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      writeStorage(SIDEBAR_COLLAPSED_KEY, String(next));
      announceStatus(next ? "Collapsed sidebar." : "Expanded sidebar.");
      return next;
    });
  }, []);

  const setSidebarWidth = useCallback((width: number, persist = true) => {
    const clamped = clampSidebarWidth(width);
    setSidebarWidthState(clamped);
    if (persist) writeStorage(SIDEBAR_WIDTH_KEY, String(clamped));
  }, []);

  const resetSidebarWidth = useCallback(() => {
    setSidebarWidthState(SIDEBAR_WIDTH_DEFAULT);
    writeStorage(SIDEBAR_WIDTH_KEY, String(SIDEBAR_WIDTH_DEFAULT));
    announceStatus("Reset sidebar width.");
  }, []);

  const closeApprovals = useCallback(() => {
    setApprovalsOpen(false);
    setTargetApprovalId(null);
  }, []);

  const openUsage = useCallback(
    (opts?: { readonly expandGlobal?: boolean }) => {
      setUsageExpandGlobal(opts?.expandGlobal === true);
      setUsageOpen(true);
    },
    [],
  );
  const closeUsage = useCallback(() => {
    setUsageOpen(false);
    setUsageExpandGlobal(false);
  }, []);

  return {
    sidebarOpen,
    setSidebarOpen,
    sidebarCollapsed,
    toggleSidebarCollapsed,
    sidebarWidth,
    setSidebarWidth,
    resetSidebarWidth,
    sidebarResizing,
    setSidebarResizing,
    paletteOpen,
    setPaletteOpen,
    approvalsOpen,
    setApprovalsOpen,
    targetApprovalId,
    setTargetApprovalId,
    closeApprovals,
    kvmOpen,
    setKvmOpen,
    kvmRestoreNonce,
    openKvm: () => {
      setKvmOpen(true);
      setKvmRestoreNonce((n) => n + 1);
    },
    settingsOpen,
    setSettingsOpen,
    shortcutsOpen,
    setShortcutsOpen,
    usageOpen,
    usageExpandGlobal,
    openUsage,
    closeUsage,
    renamingSession,
    setRenamingSession,
    deletingSession,
    setDeletingSession,
    taggingSessionId,
    setTaggingSessionId,
    manageTagsOpen,
    setManageTagsOpen,
    selectedTagIds,
    toggleTagFilter,
    clearTagFilter,
  };
}
