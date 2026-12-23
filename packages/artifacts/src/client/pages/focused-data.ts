import { useMemo, useRef } from "react";
import type { VersionSummary } from "@shepherdjerred/artifacts/procedures";
import { frameModels, readingOrder } from "#client/canvas/model.ts";
import {
  useArtifact,
  useArtifactThreads,
  useBoard,
  useVersion,
  useVersions,
} from "#client/data/queries.ts";

export type BoardSibling = {
  readonly id: string;
  readonly title: string;
  readonly shortLabel: string;
};

const PREFIX_LABEL = /^([A-Za-z0-9]{1,3})\s*[·:—–-]\s*/u;
const NAMED_OPTION =
  /^(?:concept|option|direction|take|variant)\s+([a-z0-9]{1,3})\b/iu;
const STANDALONE_LABEL = /^([A-Za-z0-9]{1,3})$/u;

export function shortLabelFor(title: string, index: number): string {
  const trimmed = title.trim();
  const prefixed = PREFIX_LABEL.exec(trimmed);
  if (prefixed?.[1] !== undefined) return prefixed[1].toUpperCase();
  const named = NAMED_OPTION.exec(trimmed);
  if (named?.[1] !== undefined) return named[1].toUpperCase();
  const standalone = STANDALONE_LABEL.exec(trimmed);
  if (standalone?.[1] !== undefined) return standalone[1].toUpperCase();
  return String(index + 1);
}

function buildSiblings(
  boardData: Parameters<typeof frameModels>[0] | undefined,
): readonly BoardSibling[] {
  if (boardData === undefined) return [];
  const orderedFrames = readingOrder(frameModels(boardData));
  const seen = new Set<string>();
  const ordered: { readonly id: string; readonly title: string }[] = [];
  for (const frame of orderedFrames) {
    seen.add(frame.id);
    ordered.push({ id: frame.id, title: frame.summary.title });
  }
  for (const item of boardData.artifacts) {
    if (!seen.has(item.id)) {
      ordered.push({ id: item.id, title: item.title });
    }
  }
  return ordered.map((item, index) => ({
    id: item.id,
    title: item.title,
    shortLabel: shortLabelFor(item.title, index),
  }));
}

function selectShownVersion(
  sorted: readonly VersionSummary[],
  requestedVersion: number,
  currentVersion: VersionSummary | null | undefined,
): VersionSummary | undefined {
  if (!Number.isNaN(requestedVersion)) {
    const match = sorted.find(
      (candidate) => candidate.number === requestedVersion,
    );
    if (match !== undefined) return match;
  }
  const currentId = currentVersion?.id;
  return (
    sorted.find((candidate) => candidate.id === currentId) ??
    currentVersion ??
    sorted[0]
  );
}

/**
 * Everything the focused view reads: the artifact, its versions newest first,
 * the version the `?v=` parameter selects (the current one by default), that
 * version's files, the artifact's threads oldest first, and the board's
 * sibling artifacts in reading order.
 */
export function useFocusedData(artifactId: string, requestedVersion: number) {
  const artifact = useArtifact(artifactId);
  const versions = useVersions(artifactId);
  const threads = useArtifactThreads(artifactId);
  const lastBoardSlug = useRef<string | undefined>(undefined);
  if (artifact.data?.boardSlug !== undefined) {
    lastBoardSlug.current = artifact.data.boardSlug;
  }
  const board = useBoard(artifact.data?.boardSlug ?? lastBoardSlug.current);

  const sorted = useMemo(
    () => [...(versions.data ?? [])].sort((a, b) => b.number - a.number),
    [versions.data],
  );
  const shown = selectShownVersion(
    sorted,
    requestedVersion,
    artifact.data?.currentVersion,
  );
  const isCurrent =
    shown !== undefined && shown.id === artifact.data?.current?.id;
  const other = useVersion(isCurrent ? undefined : shown?.id);
  const version = isCurrent ? artifact.data?.current : other.data;

  const all = useMemo(
    () =>
      [...(threads.data ?? [])].sort(
        (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt),
      ),
    [threads.data],
  );

  const siblings = useMemo(() => buildSiblings(board.data), [board.data]);
  const siblingIndex = useMemo(
    () => siblings.findIndex((sibling) => sibling.id === artifactId),
    [siblings, artifactId],
  );

  return {
    artifact,
    sorted,
    shown,
    version: version ?? undefined,
    all,
    siblings,
    siblingIndex,
  };
}
