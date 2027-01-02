import { HeaderBar, State } from "@shepherdjerred/console-ui";
import { pageType } from "@shepherdjerred/console-ui/page-type.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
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
import { useFocusedData } from "./focused-data.ts";
import { useFocusedArtifactState } from "./focused-state.ts";
import { FocusedView } from "./focused-view.tsx";
import {
  NARROW_QUERY,
  usePanelInset,
  usePanelState,
} from "#client/shell/panel-state.ts";
import { useFocusedShortcuts } from "./focused-shortcuts.ts";
import type { Placement } from "./placement-composer.tsx";

const FRAME_KINDS = new Set(["html", "site", "mermaid"]);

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
type FocusedPageLocalState = {
  readonly artifactId: string;
  readonly active: boolean;
  readonly placement: Placement | null;
  readonly diffMode: boolean;
  readonly diffBaseNumber: number | undefined;
};

function defaultFocusedPageState(
  artifactId: string,
  active: boolean,
): FocusedPageLocalState {
  return {
    artifactId,
    active,
    placement: null,
    diffMode: false,
    diffBaseNumber: undefined,
  };
}

function useFocusedPageState(artifactId: string, commentMode: boolean) {
  const [pageState, setPageState] = useState<FocusedPageLocalState>(() =>
    defaultFocusedPageState(artifactId, true),
  );
  const current =
    pageState.artifactId === artifactId
      ? pageState
      : defaultFocusedPageState(artifactId, !commentMode);

  const update = useCallback(
    (updater: (state: FocusedPageLocalState) => FocusedPageLocalState) => {
      setPageState((previous) =>
        updater(
          previous.artifactId === artifactId
            ? previous
            : defaultFocusedPageState(artifactId, !commentMode),
        ),
      );
    },
    [artifactId, commentMode],
  );

  const setActive = useCallback(
    (next: boolean | ((previous: boolean) => boolean)) => {
      update((state) => ({
        ...state,
        active: typeof next === "function" ? next(state.active) : next,
      }));
    },
    [update],
  );
  const setPlacement = useCallback(
    (next: Placement | null) => {
      update((state) => ({ ...state, placement: next }));
    },
    [update],
  );
  const setDiffMode = useCallback(
    (next: boolean | ((previous: boolean) => boolean)) => {
      update((state) => ({
        ...state,
        diffMode: typeof next === "function" ? next(state.diffMode) : next,
      }));
    },
    [update],
  );
  const setDiffBaseNumber = useCallback(
    (next: number | undefined) => {
      update((state) => ({ ...state, diffBaseNumber: next }));
    },
    [update],
  );

  return {
    ...current,
    setActive,
    setPlacement,
    setDiffMode,
    setDiffBaseNumber,
  };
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
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [presetChoice, setPreset] = useState<PresetId | null>(null);
  const {
    active,
    placement,
    diffMode,
    diffBaseNumber,
    setActive,
    setPlacement,
    setDiffMode,
    setDiffBaseNumber,
  } = useFocusedPageState(artifactId, commentMode);

  const adapterRef = useRef<AnchorAdapter | null>(null);
  const [pane, setPane] = useState<HTMLElement | null>(null);
  const create = useCreateThread();
  const resolve = useSetResolved();
  const panel = usePanelState("focused");
  const wide = !globalThis.matchMedia(NARROW_QUERY).matches;
  usePanelInset(wide && !panel.collapsed ? panel.width : 0);
  const { expand } = panel;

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
    [artifact.data, setPlacement, updateSearch],
  );

  const selectSibling = useCallback(
    (targetId: string) => {
      if (targetId === artifactId) return;
      setPlacement(null);
      setDiffMode(false);
      setDiffBaseNumber(undefined);
      void navigate({ href: `/a/${targetId}` });
    },
    [artifactId, navigate, setDiffBaseNumber, setDiffMode, setPlacement],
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

  const loadedArtifact = Loaded.fromQuery(artifact);
  const loadedShown: Loaded<VersionSummary> =
    shown === undefined ? Loaded.loading() : Loaded.done(shown);

  const submitPlacement = useCallback(
    (
      detail: NonNullable<typeof artifact.data>,
      currentShown: VersionSummary,
      body: string,
    ): void => {
      if (placement === null) return;
      create.mutate(
        {
          board: detail.boardSlug,
          artifactId: detail.id,
          versionId: currentShown.id,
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
    },
    [create, placement, setFilter, setPlacement],
  );

  // Keep one <main> mounted across loading, error, and ready states so route focus persists.
  return (
    <main
      className="ar-focus"
      id="content"
      tabIndex={-1}
      {...pageType("workspace")}
    >
      <LoadingBlock
        values={{ detail: loadedArtifact, shown: loadedShown }}
        delayMs={0}
        fallback={<FocusedStatusBody />}
        renderError={(errors) => (
          <FocusedStatusBody error={Loaded.messageOf(errors[0].error)} />
        )}
      >
        {({ detail, shown: currentShown }, meta) => (
          <FocusedView
            detail={detail}
            currentShown={currentShown}
            errors={meta.errors}
            sorted={sorted}
            version={version}
            all={all}
            siblings={siblings}
            siblingIndex={siblingIndex}
            canDiff={canDiff}
            diffMode={diffMode}
            diffBaseNumber={diffBaseNumber}
            workbookRevision={v}
            presetChoice={presetChoice}
            active={active}
            commentMode={commentMode}
            pane={pane}
            setPane={setPane}
            adapterRef={adapterRef}
            artifactState={artifactState}
            panel={panel}
            pins={pins}
            numbered={numbered}
            filter={filter}
            setFilter={setFilter}
            selectedId={selectedId}
            placement={placement}
            createPending={create.isPending}
            onSelect={select}
            onShowVersion={showVersion}
            onSelectSibling={selectSibling}
            onActiveChange={setActive}
            onCommentMode={(on) => {
              setCommentMode(on);
              if (on) setActive(false);
            }}
            onPreset={setPreset}
            onSetDiffMode={setDiffMode}
            onSetDiffBaseNumber={setDiffBaseNumber}
            onPlace={(anchor, at) => {
              setPlacement({ anchor, at });
            }}
            onSubmitPlacement={(body) => {
              submitPlacement(detail, currentShown, body);
            }}
            onCancelPlacement={() => {
              setPlacement(null);
            }}
            onGeneralComment={(body) => {
              create.mutate({
                board: detail.boardSlug,
                artifactId: detail.id,
                versionId: currentShown.id,
                anchor: { type: "general" },
                body,
              });
            }}
          />
        )}
      </LoadingBlock>
    </main>
  );
}
