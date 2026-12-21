import { pageType } from "@shepherdjerred/console-ui/page-type.ts";
import { HeaderBar, State } from "@shepherdjerred/console-ui";
import type { ThreadView } from "@shepherdjerred/artifacts/procedures";
import { useCallback, useMemo, useRef, useState } from "react";
import {
  useRouteSearch,
  useSearchUpdate,
} from "@shepherdjerred/console-client";
import { useNavigate, useParams } from "@tanstack/react-router";
import { artifactIdOf, focusedSearch } from "#client/search.ts";
import { useCreateThread, useSetResolved } from "#client/data/mutations.ts";
import { useLiveUpdates } from "#client/data/live.ts";
import { pinsOf } from "#client/lib/pins.ts";
import { Composer } from "#client/threads/composer.tsx";
import { requestReply } from "#client/threads/reply-event.ts";
import {
  filterThreads,
  ThreadList,
  WaitingHeader,
  useThreadFilter,
} from "#client/threads/thread-panel.tsx";
import type { AnchorAdapter, PresetId } from "#client/viewers/types.ts";
import { useFocusedData, type BoardSibling } from "./focused-data.ts";
import { FocusedStage } from "./focused-stage.tsx";
import { useFocusedArtifactState } from "./focused-state.ts";
import { ArtifactStateBar, SubmitConfirmModal } from "./state-bar.tsx";
import {
  defaultPreset,
  FocusedNav,
  FocusedTools,
  VersionMeta,
} from "./focused-header.tsx";
import { CommentsPanel } from "#client/shell/comments-panel.tsx";
import {
  NARROW_QUERY,
  PANEL_CLEARANCE,
  usePanelInset,
  usePanelState,
} from "#client/shell/panel-state.ts";
import { useReviewKeys } from "./focused-shortcuts.ts";
import type { Placement } from "./placement-composer.tsx";

const FRAME_KINDS = new Set(["html", "site", "mermaid"]);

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

function useFocusedShortcuts(options: {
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

function stateBarFooter(
  state: ReturnType<typeof useFocusedArtifactState>,
  diffMode: boolean,
): React.ReactNode {
  if (diffMode || !state.showBar) return null;
  return (
    <ArtifactStateBar
      data={state.data}
      revision={state.revision}
      submittedRev={state.submittedRev}
      hasSavedData={state.hasSavedData}
      saving={state.saving}
      submitting={state.submitting}
      resetting={state.resetting}
      error={state.error}
      onSubmit={state.directSubmit}
      onReset={state.reset}
    />
  );
}

function FocusedStateModal({
  state,
}: {
  readonly state: ReturnType<typeof useFocusedArtifactState>;
}): React.JSX.Element {
  return (
    <SubmitConfirmModal
      open={state.submitPrompt !== null}
      summary={state.submitPrompt?.summary}
      data={state.data}
      submitting={state.submitting}
      onConfirm={state.confirmSubmit}
      onClose={state.closeSubmitPrompt}
    />
  );
}

export function FocusedPage(): React.JSX.Element {
  const artifactId = artifactIdOf(useParams({ strict: false }));
  const navigate = useNavigate();
  const { v } = useRouteSearch(focusedSearch);
  const updateSearch = useSearchUpdate();
  const { artifact, sorted, shown, version, all, siblings, siblingIndex } =
    useFocusedData(artifactId, v ?? Number.NaN);
  useLiveUpdates(artifact.data?.boardSlug);

  const [filter, setFilter] = useThreadFilter();
  const [commentMode, setCommentMode] = useState(false);
  const [active, setActive] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [placement, setPlacement] = useState<Placement | null>(null);
  const [presetChoice, setPreset] = useState<PresetId | null>(null);
  const [diffMode, setDiffMode] = useState(false);
  const [diffBaseNumber, setDiffBaseNumber] = useState<number | undefined>(
    undefined,
  );
  const adapterRef = useRef<AnchorAdapter | null>(null);
  const [pane, setPane] = useState<HTMLElement | null>(null);
  const create = useCreateThread();
  const resolve = useSetResolved();
  const panel = usePanelState("focused");
  const wide = !globalThis.matchMedia(NARROW_QUERY).matches;
  usePanelInset(wide && !panel.collapsed ? PANEL_CLEARANCE : 0);
  const { expand } = panel;

  const [prevArtifactId, setPrevArtifactId] = useState(artifactId);

  if (artifactId !== prevArtifactId) {
    setPrevArtifactId(artifactId);
    setPlacement(null);
    setDiffMode(false);
    setDiffBaseNumber(undefined);
    setActive(!commentMode);
  }

  const numbered = useMemo(
    () => new Map(all.map((thread, position) => [thread.id, position + 1])),
    [all],
  );
  const visible = filterThreads(all, filter);
  const pins = useMemo(
    () =>
      pinsOf(visible, shown?.number ?? null).map((pin) => ({
        ...pin,
        index: numbered.get(pin.id) ?? pin.index,
      })),
    [visible, shown?.number, numbered],
  );

  const select = useCallback(
    (threadId: string) => {
      setSelectedId(threadId);
      const thread = all.find((candidate) => candidate.id === threadId);
      if (thread !== undefined) adapterRef.current?.reveal?.(thread.anchor);
      // A pin, J/K or a new comment opens the panel on the thread.
      expand();
      requestAnimationFrame(() => {
        document
          .querySelector(`[id="thread-${threadId}"]`)
          ?.scrollIntoView({ block: "nearest" });
      });
    },
    [all, expand],
  );

  const showVersion = useCallback(
    (number: number) => {
      updateSearch({ v: String(number) }, { replace: true });
      setPlacement(null);
    },
    [updateSearch],
  );

  const selectSibling = useCallback(
    (targetId: string) => {
      if (targetId === artifactId) return;
      setPlacement(null);
      setDiffMode(false);
      setDiffBaseNumber(undefined);
      void navigate({ href: `/a/${targetId}` });
    },
    [artifactId, navigate],
  );

  const kind = artifact.data?.kind;
  const framed = kind !== undefined && FRAME_KINDS.has(kind);
  const canDiff = kind === "markdown" && sorted.length >= 2;

  const artifactState = useFocusedArtifactState({
    artifactId,
    versionId: shown?.id,
    onSubmittedThread: (threadId) => {
      setSelectedId(threadId);
      expand();
      setFilter("open");
    },
  });

  useFocusedShortcuts({
    framed,
    active,
    commentMode,
    placing: placement !== null,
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
    cancelPlacement: () => {
      setPlacement(null);
    },
    resolve,
  });

  // Keep the focused main element mounted while the query settles.
  if (artifact.isError)
    return (
      <main id="content" tabIndex={-1}>
        <HeaderBar title="Artifact not found" />
        <State kind="error">{artifact.error.message}</State>
      </main>
    );
  if (shown === undefined || artifact.data === undefined)
    return (
      <main id="content" tabIndex={-1}>
        <HeaderBar title="Artifact" />
        <State kind="loading">Loading…</State>
      </main>
    );

  const detail = artifact.data;
  const latest = sorted[0]?.number ?? shown.number;

  function submitPlacement(body: string): void {
    if (placement === null || shown === undefined) return;
    create.mutate(
      {
        board: detail.boardSlug,
        artifactId: detail.id,
        versionId: shown.id,
        anchor: placement.anchor,
        body,
      },
      {
        onSuccess: (thread) => {
          setPlacement(null);
          setSelectedId(thread.id);
          expand();
          setFilter("open");
        },
      },
    );
  }

  const openCount = all.filter((thread) => thread.state === "open").length;
  const preset = presetChoice ?? defaultPreset(shown.viewport);
  const openDiffFrom = canDiff
    ? (baseNumber: number) => {
        setDiffBaseNumber(baseNumber);
        setDiffMode(true);
      }
    : undefined;

  return (
    <main
      className="ar-focus"
      id="content"
      tabIndex={-1}
      {...pageType("workspace")}
    >
      <title>{`${detail.title} · Artifacts`}</title>
      <FocusedStage
        pane={pane}
        setPane={setPane}
        detail={{ id: detail.id, title: detail.title, kind: detail.kind }}
        sorted={sorted}
        shown={shown}
        version={version}
        showDiff={canDiff && diffMode}
        diffBaseNumber={diffBaseNumber}
        onCloseDiff={() => {
          setDiffMode(false);
        }}
        onOpenDiff={openDiffFrom}
        active={active}
        onActiveChange={setActive}
        preset={preset}
        adapterRef={adapterRef}
        state={artifactState.bridge}
        footer={stateBarFooter(artifactState, diffMode)}
        review={{
          commentMode,
          pins,
          selectedId,
          onSelect: select,
          onPlace: (anchor, at) => {
            setPlacement({ anchor, at });
          },
        }}
        placement={placement}
        pending={create.isPending}
        onSubmitPlacement={submitPlacement}
        onCancelPlacement={() => {
          setPlacement(null);
        }}
      />
      <FocusedNav
        title={detail.title}
        boardSlug={detail.boardSlug}
        boardTitle={detail.boardTitle}
        versions={sorted}
        shown={shown}
        version={version}
        onVersion={showVersion}
        canDiff={canDiff}
        diffMode={diffMode}
        onToggleDiff={() => {
          setDiffMode((on) => !on);
        }}
        siblings={siblings}
        siblingIndex={siblingIndex}
        onSelectSibling={selectSibling}
      />
      <FocusedTools
        framed={framed}
        preset={preset}
        onPreset={setPreset}
        commentMode={commentMode}
        onCommentMode={(on) => {
          setCommentMode(on);
          if (on) setActive(false);
        }}
        siblings={siblings}
        currentArtifactId={detail.id}
        onSelectSibling={selectSibling}
      />
      <CommentsPanel
        state={panel}
        scope={{ artifactId: detail.id }}
        openCount={openCount}
        header={
          <>
            <VersionMeta shown={shown} />
            <WaitingHeader
              scope={{ type: "artifact", artifactId: detail.id }}
            />
          </>
        }
        footer={
          <Composer
            label="General comment"
            pending={create.isPending}
            onSubmit={(body) => {
              create.mutate({
                board: detail.boardSlug,
                artifactId: detail.id,
                versionId: shown.id,
                anchor: { type: "general" },
                body,
              });
            }}
          />
        }
      >
        <ThreadList
          threads={all}
          filter={filter}
          onFilter={setFilter}
          selectedId={selectedId}
          onSelect={select}
          currentVersion={latest}
          viewedVersion={shown.number}
          indexOf={(thread) => numbered.get(thread.id) ?? null}
          onViewVersion={showVersion}
          empty={
            filter === "open"
              ? "No open threads. Press C and click to comment."
              : "No threads here."
          }
        />
      </CommentsPanel>
      <FocusedStateModal state={artifactState} />
    </main>
  );
}
