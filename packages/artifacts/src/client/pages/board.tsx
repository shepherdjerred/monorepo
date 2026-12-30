import { pageType } from "@shepherdjerred/console-ui/page-type.ts";
import {
  Banner,
  ButtonLink,
  HeaderBar,
  State,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { ListIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { RouterLink, useRouteSearch } from "@shepherdjerred/console-client";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useCreateThread } from "#client/data/mutations.ts";
import { useLiveUpdates } from "#client/data/live.ts";
import { useBoard, useBoardThreads } from "#client/data/queries.ts";
import { Canvas } from "#client/canvas/canvas.tsx";
import { canvasPins, frameModels } from "#client/canvas/model.ts";
import { CommentsPanel } from "#client/shell/comments-panel.tsx";
import { FloatingNav } from "#client/shell/floating-nav.tsx";
import {
  NARROW_QUERY,
  PANEL_INSET,
  usePanelInset,
  usePanelState,
} from "#client/shell/panel-state.ts";
import { BoardBacklinks } from "#client/threads/board-backlinks.tsx";
import { Composer } from "#client/threads/composer.tsx";
import { ThreadList, useThreadFilter } from "#client/threads/thread-panel.tsx";
import { boardSearch, slugOf } from "#client/search.ts";
import { displayBoardTitle } from "./inbox-table.tsx";

/**
 * The board as a free canvas of frames, with the board's threads beside it.
 * The outline route is the keyboard and screen-reader path to the same data.
 */
export function BoardPage(): React.JSX.Element {
  const slug = slugOf(useParams({ strict: false }));
  const { view } = useRouteSearch(boardSearch);
  const navigate = useNavigate();
  useLiveUpdates(slug);
  const board = useBoard(slug);
  const loadedBoard = Loaded.fromQuery(board);
  const threads = useBoardThreads(slug);
  const create = useCreateThread();
  const [filter, setFilter] = useThreadFilter();
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);

  const frames = useMemo(
    () => (board.data === undefined ? [] : frameModels(board.data)),
    [board.data],
  );
  const all = useMemo(() => threads.data ?? [], [threads.data]);
  const pins = useMemo(
    () => canvasPins(all, new Map(frames.map((frame) => [frame.id, frame]))),
    [all, frames],
  );
  const titles = useMemo(
    () => new Map(frames.map((frame) => [frame.id, frame.summary.title])),
    [frames],
  );
  const panel = usePanelState("board");
  const openCount = all.filter((thread) => thread.state === "open").length;
  // A wide screen keeps the open panel's strip clear; a narrow one overlays a sheet.
  const wide = !globalThis.matchMedia(NARROW_QUERY).matches;
  const inset = wide && !panel.collapsed ? panel.width + 2 * PANEL_INSET : 0;
  usePanelInset(inset);
  const { expand } = panel;
  const selectThread = useCallback(
    (id: string | null, options?: { readonly expandIfCollapsed?: boolean }) => {
      setSelectedThreadId(id);
      if (id === null) return;
      if (options?.expandIfCollapsed !== false) expand();
      requestAnimationFrame(() => {
        document
          .querySelector(`[id="thread-${id}"]`)
          ?.scrollIntoView({ block: "nearest" });
      });
    },
    [expand],
  );
  const pinNumber = useMemo(
    () => new Map(pins.map((pin) => [pin.id, pin.index])),
    [pins],
  );

  // A board launched on one artifact (or holding a single artifact with no
  // canvas notes) opens focused by default; `?view=canvas` forces the canvas.
  const redirectTarget = useMemo(() => {
    if (view === "canvas" || board.data === undefined) return null;
    const { launch, notes } = board.data.index;
    const hasNotes = Object.keys(notes).length > 0;
    if (hasNotes) return null;
    if (launch.view === "focused" && launch.artifactId !== undefined) {
      return launch.artifactId;
    }
    if (frames.length === 1) {
      return frames[0]?.id ?? null;
    }
    return null;
  }, [board.data, frames, view]);

  useEffect(() => {
    if (redirectTarget === null) return;
    void navigate({
      to: "/a/$artifactId",
      params: { artifactId: redirectTarget },
      replace: true,
    });
  }, [navigate, redirectTarget]);

  if (redirectTarget !== null)
    return (
      <main id="content" tabIndex={-1}>
        <HeaderBar title="Board" />
        <State kind="loading">Loading…</State>
      </main>
    );

  return (
    <LoadingBlock
      values={{ board: loadedBoard }}
      delayMs={0}
      fallback={
        <main id="content" tabIndex={-1}>
          <HeaderBar title="Board" />
          <State kind="loading">Loading…</State>
        </main>
      }
      renderError={(errors) => (
        <main id="content" tabIndex={-1}>
          <HeaderBar title="Board not found" />
          <State
            kind="error"
            action={
              <ButtonLink render={<RouterLink href="/" />}>
                Back to the inbox
              </ButtonLink>
            }
          >
            {Loaded.messageOf(errors[0].error)}
          </State>
        </main>
      )}
    >
      {({ board: currentBoard }, meta) => {
        const boardHeading = displayBoardTitle(
          currentBoard.board.title,
          currentBoard.board.slug,
        );
        return (
          <main
            className="ar-board"
            id="content"
            tabIndex={-1}
            {...pageType("workspace")}
          >
            <title>{`${boardHeading} · Artifacts`}</title>
            {meta.errors.length > 0 ? (
              <Banner severity="warning" role="status">
                Showing the last loaded board. Refresh failed:{" "}
                {Loaded.messageOf(meta.errors[0]?.error)}
              </Banner>
            ) : null}
            <Canvas
              key={slug}
              slug={slug}
              data={currentBoard}
              pins={pins}
              selectedThreadId={selectedThreadId}
              onSelectThread={selectThread}
              rightInset={inset}
            />
            <FloatingNav
              lead={<h1 className="ar-fnav-title">{boardHeading}</h1>}
              actions={
                <RouterLink
                  className="ui-icon-btn"
                  href={`/b/${slug}/outline`}
                  aria-label="List view"
                  title="List view"
                >
                  <ListIcon aria-hidden="true" />
                </RouterLink>
              }
              menu={[
                { key: "list", label: "List view", to: `/b/${slug}/outline` },
              ]}
            />
            <CommentsPanel
              state={panel}
              variant="floating"
              scope={{ board: slug }}
              openCount={openCount}
              footer={
                <Composer
                  label="Comment on the board"
                  placeholder="Add a board comment…"
                  hideLabel
                  pending={create.isPending}
                  onSubmit={(body) => {
                    create.mutate({
                      board: slug,
                      anchor: { type: "board", page: 0, x: 0, y: 0 },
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
                selectedId={selectedThreadId}
                onSelect={selectThread}
                currentVersion={null}
                indexOf={(thread) => pinNumber.get(thread.id) ?? null}
                contextOf={(thread) =>
                  thread.artifactId === null
                    ? null
                    : (titles.get(thread.artifactId) ?? null)
                }
                empty="No comments yet. Press C and click the canvas to pin one."
              />
              <BoardBacklinks slug={slug} />
            </CommentsPanel>
          </main>
        );
      }}
    </LoadingBlock>
  );
}
