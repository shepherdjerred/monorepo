import { useState, useSyncExternalStore } from "react";
import type { MergeStatus } from "@shepherdjerred/ops-model/merge.ts";

type MergeSelection =
  | { readonly kind: "batch"; readonly id: string }
  | { readonly kind: "train"; readonly id: string };

const BATCH_SELECTION_PATTERN = /^MB-[1-9]\d{0,15}$/iu;
const TRAIN_SELECTION_PATTERN = /^MT-[1-9]\d{0,15}$/iu;
const selectionListeners = new Set<() => void>();

/**
 * Parses `?selected=MB-N` or `?selected=MT-N` deep-link parameters.
 * Normalizes case to uppercase (`mb-12` → `MB-12`). Invalid values return null.
 */
function parseMergeSelection(search: string): MergeSelection | null {
  const raw = new URLSearchParams(search).get("selected")?.trim();
  if (raw === undefined || raw === "") return null;
  if (BATCH_SELECTION_PATTERN.test(raw)) {
    return { kind: "batch", id: raw.toUpperCase() };
  }
  if (TRAIN_SELECTION_PATTERN.test(raw)) {
    return { kind: "train", id: raw.toUpperCase() };
  }
  return null;
}

/**
 * Builds an updated query string with `selected` set or removed while
 * preserving unrelated search parameters.
 */
function formatMergeSelectionSearch(
  currentSearch: string,
  selectedId: string | null,
): string {
  const params = new URLSearchParams(currentSearch);
  if (selectedId === null || selectedId === "") {
    params.delete("selected");
  } else {
    params.set("selected", selectedId);
  }
  const next = params.toString();
  return next === "" ? "" : `?${next}`;
}

function subscribeLocationSearch(callback: () => void): () => void {
  selectionListeners.add(callback);
  const hasEvents = typeof globalThis.addEventListener === "function";
  if (hasEvents) globalThis.addEventListener("popstate", callback);
  return () => {
    selectionListeners.delete(callback);
    if (hasEvents) globalThis.removeEventListener("popstate", callback);
  };
}

function getLocationSearch(): string {
  return "location" in globalThis ? globalThis.location.search : "";
}

function writeWindowSelection(selectedId: string | null): void {
  if (!("location" in globalThis) || !("history" in globalThis)) return;
  const nextSearch = formatMergeSelectionSearch(
    globalThis.location.search,
    selectedId,
  );
  if (nextSearch === globalThis.location.search) return;
  const nextUrl = `${globalThis.location.pathname}${nextSearch}${globalThis.location.hash}`;
  globalThis.history.replaceState(globalThis.history.state, "", nextUrl);
  for (const listener of selectionListeners) listener();
}

function useMergeSelection(
  items: readonly MergeStatus[],
  fallbackBatchId: string | null,
) {
  const search = useSyncExternalStore(
    subscribeLocationSearch,
    getLocationSearch,
    () => "",
  );
  const urlSelection = parseMergeSelection(search);
  const [localBatchId, setLocalBatchId] = useState<string | null>(null);

  const selected =
    urlSelection?.kind === "batch" &&
    items.some((item) => item.id === urlSelection.id)
      ? urlSelection.id
      : (localBatchId ?? fallbackBatchId);
  const selectedTrainId =
    urlSelection?.kind === "train" ? urlSelection.id : null;

  function selectBatch(id: string) {
    setLocalBatchId(id);
    writeWindowSelection(id);
  }

  return {
    selected,
    selectedTrainId,
    selectBatch,
    selectTrain: writeWindowSelection,
  };
}

export const mergeSelection = {
  parse: parseMergeSelection,
  formatSearch: formatMergeSelectionSearch,
  use: useMergeSelection,
};
