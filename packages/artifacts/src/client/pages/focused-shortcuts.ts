import type { ThreadView } from "@shepherdjerred/artifacts/procedures";
import type { useSetResolved } from "#client/data/mutations.ts";
import { useShortcuts } from "#client/shell/shortcuts.ts";
import { requestReply } from "#client/threads/reply-event.ts";
import type { BoardSibling, useFocusedData } from "./focused-data.ts";

export type ReviewKeys = {
  readonly framed: boolean;
  readonly active: boolean;
  readonly commentMode: boolean;
  readonly placing: boolean;
  readonly selected: ThreadView | undefined;
  readonly toggleCommentMode: () => void;
  readonly setActive: (active: boolean) => void;
  readonly setCommentMode: (on: boolean) => void;
  readonly cancelPlacement: () => void;
  readonly step: (direction: 1 | -1) => void;
  readonly version: (direction: 1 | -1) => void;
  readonly replyTo: (threadId: string) => void;
  readonly toggleResolved: (thread: ThreadView) => void;
  readonly sibling?: ((direction: 1 | -1) => void) | undefined;
  readonly toggleDiff?: (() => void) | undefined;
};

/** C comment, Enter interact, Esc leave, J/K thread, R reply, E resolve, [ ] version, ,/. option, D diff. */
export function useReviewKeys(keys: ReviewKeys): void {
  useShortcuts([
    { key: "c", run: keys.toggleCommentMode },
    {
      key: "Enter",
      run: (event) => {
        if (keys.framed && !keys.active && !keys.commentMode)
          keys.setActive(true);
        else event.preventDefault();
      },
    },
    {
      key: "Escape",
      run: () => {
        if (keys.placing) keys.cancelPlacement();
        else if (keys.active) keys.setActive(false);
        else keys.setCommentMode(false);
      },
    },
    {
      key: "j",
      run: () => {
        keys.step(1);
      },
    },
    {
      key: "k",
      run: () => {
        keys.step(-1);
      },
    },
    {
      key: "r",
      run: (event) => {
        if (keys.selected === undefined) return;
        event.preventDefault();
        keys.replyTo(keys.selected.id);
      },
    },
    {
      key: "e",
      run: () => {
        if (keys.selected !== undefined) keys.toggleResolved(keys.selected);
      },
    },
    {
      key: "[",
      run: () => {
        keys.version(-1);
      },
    },
    {
      key: "]",
      run: () => {
        keys.version(1);
      },
    },
    ...(keys.sibling === undefined
      ? []
      : [
          {
            key: ",",
            run: () => {
              keys.sibling?.(-1);
            },
          },
          {
            key: ".",
            run: () => {
              keys.sibling?.(1);
            },
          },
        ]),
    ...(keys.toggleDiff === undefined
      ? []
      : [
          {
            key: "d",
            run: () => {
              keys.toggleDiff?.();
            },
          },
        ]),
  ]);
}

function nextSiblingId(
  siblings: readonly BoardSibling[],
  siblingIndex: number,
  direction: 1 | -1,
): string | null {
  if (siblings.length <= 1 || siblingIndex < 0) return null;
  const target =
    siblings[(siblingIndex + direction + siblings.length) % siblings.length];
  return target?.id ?? null;
}

export function useFocusedShortcuts(options: {
  readonly framed: boolean;
  readonly active: boolean;
  readonly commentMode: boolean;
  readonly placing: boolean;
  readonly all: readonly ThreadView[];
  readonly visible: readonly ThreadView[];
  readonly selectedId: string | null;
  readonly sorted: ReturnType<typeof useFocusedData>["sorted"];
  readonly shown: ReturnType<typeof useFocusedData>["shown"];
  readonly siblings: readonly BoardSibling[];
  readonly siblingIndex: number;
  readonly canDiff: boolean;
  readonly select: (threadId: string) => void;
  readonly showVersion: (number: number) => void;
  readonly selectSibling: (id: string) => void;
  readonly setActive: (active: boolean) => void;
  readonly setCommentMode: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setDiffMode: React.Dispatch<React.SetStateAction<boolean>>;
  readonly cancelPlacement: () => void;
  readonly resolve: ReturnType<typeof useSetResolved>;
}): void {
  const {
    framed,
    active,
    commentMode,
    placing,
    all,
    visible,
    selectedId,
    sorted,
    shown,
    siblings,
    siblingIndex,
    canDiff,
    select,
    showVersion,
    selectSibling,
    setActive,
    setCommentMode,
    setDiffMode,
    cancelPlacement,
    resolve,
  } = options;

  useReviewKeys({
    framed,
    active,
    commentMode,
    placing,
    selected: all.find((thread) => thread.id === selectedId),
    toggleCommentMode: () => {
      setCommentMode((value) => !value);
      setActive(false);
    },
    setActive,
    setCommentMode,
    cancelPlacement,
    step: (direction) => {
      const at = visible.findIndex((thread) => thread.id === selectedId);
      const next = visible[(at + direction + visible.length) % visible.length];
      if (next !== undefined) select(next.id);
    },
    version: (direction) => {
      const at = sorted.findIndex((candidate) => candidate.id === shown?.id);
      const next = sorted[at - direction];
      if (next !== undefined) showVersion(next.number);
    },
    sibling:
      siblings.length > 1
        ? (direction) => {
            const nextId = nextSiblingId(siblings, siblingIndex, direction);
            if (nextId !== null) selectSibling(nextId);
          }
        : undefined,
    toggleDiff: canDiff
      ? () => {
          setDiffMode((on) => !on);
        }
      : undefined,
    replyTo: requestReply,
    toggleResolved: (thread) => {
      resolve.mutate({
        threadId: thread.id,
        resolved: thread.state === "open",
      });
    },
  });
}
