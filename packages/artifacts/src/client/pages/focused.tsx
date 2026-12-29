import { pageType } from "@shepherdjerred/console-ui/page-type.ts";
import { HeaderBar, State } from "@shepherdjerred/console-ui";
import type {
  ThreadView,
  VersionSummary,
} from "@shepherdjerred/artifacts/procedures";
import { useCallback, useMemo, useRef, useState } from "react";
import {
  useRouteSearch,
  useSearchUpdate,
} from "@shepherdjerred/console-client";
import { useNavigate, useParams } from "@tanstack/react-router";
import { artifactIdOf, focusedSearch } from "#client/search.ts";
import { useCreateThread, useSetResolved } from "#client/data/mutations.ts";
import { useLiveUpdates } from "#client/data/live.ts";
import { pinsOf, type Pin } from "#client/lib/pins.ts";
import {
  filterThreads,
  useThreadFilter,
} from "#client/threads/thread-panel.tsx";
import type { AnchorAdapter, PresetId } from "#client/viewers/types.ts";
import { FocusedComments } from "./focused-comments.tsx";
import { useFocusedData } from "./focused-data.ts";
import { FocusedStage } from "./focused-stage.tsx";
import { useFocusedArtifactState } from "./focused-state.ts";
import { ArtifactStateInline, FocusedStateModal } from "./state-bar.tsx";
import { defaultPreset, FocusedNav, FocusedTools } from "./focused-header.tsx";
import {
  NARROW_QUERY,
  usePanelInset,
  usePanelState,
} from "#client/shell/panel-state.ts";
import { useFocusedShortcuts } from "./focused-shortcuts.ts";
import type { Placement } from "./placement-composer.tsx";

const FRAME_KINDS = new Set(["html", "site", "mermaid"]);
const WEB_DEMO_KINDS = new Set(["html", "site"]);

function buildStateSlot(
  diffMode: boolean,
  artifactState: ReturnType<typeof useFocusedArtifactState>,
): React.JSX.Element | null {
  if (diffMode || !artifactState.showBar) return null;
  return (
    <ArtifactStateInline
      revision={artifactState.revision}
      submittedRev={artifactState.submittedRev}
      hasSavedData={artifactState.hasSavedData}
      trustedAutoSubmit={artifactState.trustedAutoSubmit}
      autoSubmitSecondsLeft={artifactState.autoSubmitSecondsLeft}
      saving={artifactState.saving}
      submitting={artifactState.submitting}
      error={artifactState.error}
      onSubmit={artifactState.directSubmit}
    />
  );
}

function FocusedStatusBody({
  error,
}: {
  readonly error?: string | undefined;
}): React.JSX.Element {
  return error === undefined ? (
    <>
      <HeaderBar title="Artifact" />
      <State kind="loading">Loading…</State>
    </>
  ) : (
    <>
      <HeaderBar title="Artifact not found" />
      <State kind="error">{error}</State>
    </>
  );
}

function computeFocusedDisplay(options: {
  readonly kind: string;
  readonly canDiff: boolean;
  readonly presetChoice: PresetId | null;
  readonly viewport: VersionSummary["viewport"];
  readonly onOpenDiff: (baseNumber: number) => void;
}) {
  return {
    preset: options.presetChoice ?? defaultPreset(options.viewport),
    showViewportPresets:
      WEB_DEMO_KINDS.has(options.kind) && options.viewport !== null,
    openDiffFrom: options.canDiff ? options.onOpenDiff : undefined,
  };
}

function focusedPins(
  visible: readonly ThreadView[],
  shown: VersionSummary | undefined,
  numbered: ReadonlyMap<string, number>,
): Pin[] {
  return pinsOf(visible, shown?.number ?? null).map((pin) => ({
    ...pin,
    index: numbered.get(pin.id) ?? pin.index,
  }));
}

function versionParam(
  data: ReturnType<typeof useFocusedData>["artifact"]["data"],
  number: number,
): string | undefined {
  return data?.kind === "workbook" && data.currentVersion?.number === number
    ? undefined
    : String(number);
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
  usePanelInset(wide && !panel.collapsed ? panel.width : 0);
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
    () => focusedPins(visible, shown, numbered),
    [visible, shown, numbered],
  );

  const select = useCallback(
    (threadId: string) => {
      setSelectedId(threadId);
      const thread = all.find((candidate) => candidate.id === threadId);
      if (thread !== undefined) adapterRef.current?.reveal?.(thread.anchor);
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
      updateSearch(
        { v: versionParam(artifact.data, number) },
        { replace: true },
      );
      setPlacement(null);
    },
    [artifact.data, updateSearch],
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

  // Keep the focused <main> element mounted while the query settles.
  if (shown === undefined || artifact.data === undefined || artifact.isError) {
    return (
      <main id="content" tabIndex={-1}>
        <FocusedStatusBody
          error={artifact.isError ? artifact.error.message : undefined}
        />
      </main>
    );
  }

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
          setFilter("open");
        },
      },
    );
  }

  const { preset, showViewportPresets, openDiffFrom } = computeFocusedDisplay({
    kind: detail.kind,
    canDiff,
    presetChoice,
    viewport: shown.viewport,
    onOpenDiff: (baseNumber) => {
      setDiffBaseNumber(baseNumber);
      setDiffMode(true);
    },
  });

  const stateSlot = buildStateSlot(diffMode, artifactState);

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
        workbookRevision={v}
        active={active}
        onActiveChange={setActive}
        preset={preset}
        adapterRef={adapterRef}
        state={artifactState.bridge}
        footer={
          <FocusedTools
            showViewportPresets={showViewportPresets}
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
            stateSlot={stateSlot}
          />
        }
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
      <FocusedComments
        panel={panel}
        artifactId={detail.id}
        shown={shown}
        latest={latest}
        all={all}
        numbered={numbered}
        filter={filter}
        onFilter={setFilter}
        selectedId={selectedId}
        onSelect={select}
        onViewVersion={showVersion}
        pending={create.isPending}
        onGeneralComment={(body) => {
          create.mutate({
            board: detail.boardSlug,
            artifactId: detail.id,
            versionId: shown.id,
            anchor: { type: "general" },
            body,
          });
        }}
      />
      <FocusedStateModal state={artifactState} />
    </main>
  );
}
