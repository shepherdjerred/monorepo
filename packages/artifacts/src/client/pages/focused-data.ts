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

const SHORT_PREFIX = /^([A-Za-z0-9]{1,3})\s*·\s*/u;

function shortLabelFor(title: string, index: number): string {
  const match = SHORT_PREFIX.exec(title);
  return match?.[1] ?? String(index + 1);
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
  const currentId = artifact.data?.currentVersion?.id;
  const requested = Number.isNaN(requestedVersion)
    ? undefined
    : sorted.find((candidate) => candidate.number === requestedVersion);
  const shown: VersionSummary | undefined =
    requested ??
    sorted.find((candidate) => candidate.id === currentId) ??
    artifact.data?.currentVersion ??
    sorted[0];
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

  const siblings = useMemo<readonly BoardSibling[]>(() => {
    if (board.data === undefined) return [];
    const orderedFrames = readingOrder(frameModels(board.data));
    const seen = new Set<string>();
    const ordered: { readonly id: string; readonly title: string }[] = [];
    for (const frame of orderedFrames) {
      seen.add(frame.id);
      ordered.push({ id: frame.id, title: frame.summary.title });
    }
    for (const item of board.data.artifacts) {
      if (!seen.has(item.id)) {
        ordered.push({ id: item.id, title: item.title });
      }
    }
    return ordered.map((item, index) => ({
      id: item.id,
      title: item.title,
      shortLabel: shortLabelFor(item.title, index),
    }));
  }, [board.data]);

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
