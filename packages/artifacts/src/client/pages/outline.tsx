import {
  Banner,
  ButtonLink,
  Chip,
  HeaderBar,
  Section,
  State,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { noop } from "#client/lib/noop.ts";
import { RouterLink } from "@shepherdjerred/console-client";
import { useParams } from "@tanstack/react-router";
import { slugOf } from "#client/search.ts";
import { displayBoardTitle } from "./inbox-table.tsx";
import { useCreateThread } from "#client/data/mutations.ts";
import { useLiveUpdates } from "#client/data/live.ts";
import { useBoard, useBoardThreads } from "#client/data/queries.ts";
import { BoardBacklinks } from "#client/threads/board-backlinks.tsx";
import { Composer } from "#client/threads/composer.tsx";
import { ThreadCard } from "#client/threads/thread-card.tsx";
import { WaitingHeader } from "#client/threads/thread-panel.tsx";
import { KIND_LABEL } from "#client/canvas/placeholder.tsx";

function OutlineFrameItem({
  artifact,
  threads,
  pending,
  onCreate,
}: {
  readonly artifact: {
    readonly id: string;
    readonly kind: keyof typeof KIND_LABEL;
    readonly title: string;
    readonly currentVersion: {
      readonly id: string;
      readonly number: number;
      readonly publisher: { readonly name: string };
    } | null;
  };
  readonly threads: readonly React.ComponentProps<
    typeof ThreadCard
  >["thread"][];
  readonly pending: boolean;
  readonly onCreate: (body: string) => void;
}): React.JSX.Element {
  const openCount = threads.filter((thread) => thread.state === "open").length;
  return (
    <li data-testid="outline-frame">
      <Section
        title={
          <span className="ar-outline-head">
            <Chip>{KIND_LABEL[artifact.kind]}</Chip>
            <RouterLink className="ar-outline-title" href={`/a/${artifact.id}`}>
              {artifact.title}
            </RouterLink>
          </span>
        }
        actions={
          <ButtonLink render={<RouterLink href={`/a/${artifact.id}`} />}>
            Open
          </ButtonLink>
        }
      >
        <div className="ui-section-body ar-outline-body">
          <p className="ui-muted">
            {artifact.currentVersion === null
              ? "No version"
              : `v${String(artifact.currentVersion.number)} by ${artifact.currentVersion.publisher.name}`}
            {` · ${String(openCount)} open`}
          </p>
          {threads.length === 0 ? null : (
            <ul
              className="ar-threads"
              aria-label={`Threads on ${artifact.title}`}
            >
              {threads.map((thread, position) => (
                <ThreadCard
                  key={thread.id}
                  thread={thread}
                  index={position + 1}
                  selected={false}
                  currentVersion={artifact.currentVersion?.number ?? null}
                  onSelect={noop}
                />
              ))}
            </ul>
          )}
          <Composer
            label={`Comment on ${artifact.title}`}
            compact
            pending={pending}
            onSubmit={onCreate}
          />
        </div>
      </Section>
    </li>
  );
}

/**
 * The accessible way to review a board: frames and threads as one nested
 * list, every action a plain button or link in reading order.
 */
export function OutlinePage(): React.JSX.Element {
  const slug = slugOf(useParams({ strict: false }));
  useLiveUpdates(slug);
  const board = useBoard(slug);
  const loadedBoard = Loaded.fromQuery(board);
  const threads = useBoardThreads(slug);
  const create = useCreateThread();

  return (
    <LoadingBlock
      values={{ board: loadedBoard }}
      delayMs={0}
      fallback={
        <main id="content" tabIndex={-1}>
          <title>Outline · Artifacts</title>
          <HeaderBar title="Outline" />
          <State kind="loading">Loading…</State>
        </main>
      }
      renderError={(errors) => (
        <main id="content" tabIndex={-1}>
          <title>Outline · Artifacts</title>
          <HeaderBar title="Outline" />
          <State kind="error">{Loaded.messageOf(errors[0].error)}</State>
        </main>
      )}
    >
      {({ board: currentBoard }, meta) => {
        const { index, artifacts } = currentBoard;
        // Sticky notes and titles carry text; drawings have none to read.
        const texts = Object.entries(index.notes).flatMap(([id, note]) =>
          note.type === "sticky" || note.type === "title"
            ? [
                {
                  id,
                  kind: note.type === "sticky" ? "Sticky" : "Title",
                  text: note.text,
                },
              ]
            : [],
        );
        const byId = new Map(
          artifacts.map((artifact) => [artifact.id, artifact]),
        );
        const all = threads.data ?? [];
        const boardLevel = all.filter((thread) => thread.artifactId === null);

        const boardHeading = displayBoardTitle(
          currentBoard.board.title,
          currentBoard.board.slug,
        );

        return (
          <main id="content" tabIndex={-1}>
            <title>{`${boardHeading} outline · Artifacts`}</title>
            <HeaderBar
              title={boardHeading}
              actions={
                <ButtonLink
                  render={<RouterLink href={`/b/${slug}?view=canvas`} />}
                >
                  Visual board
                </ButtonLink>
              }
            />
            {meta.errors.length > 0 ? (
              <Banner severity="warning" role="status">
                Showing the last loaded outline. Refresh failed:{" "}
                {Loaded.messageOf(meta.errors[0]?.error)}
              </Banner>
            ) : null}
            <div className="ui-section-body ar-outline-summary">
              {currentBoard.board.description === "" ? null : (
                <p className="ui-muted">{currentBoard.board.description}</p>
              )}
              <WaitingHeader scope={{ type: "board", board: slug }} />
            </div>
            <ol className="ar-outline-list" role="list" aria-label="Frames">
              {index.order.flatMap((id) => {
                const artifact = byId.get(id);
                if (artifact === undefined) return [];
                const own = all.filter((thread) => thread.artifactId === id);
                return [
                  <OutlineFrameItem
                    key={id}
                    artifact={artifact}
                    threads={own}
                    pending={create.isPending}
                    onCreate={(body) => {
                      create.mutate({
                        board: slug,
                        artifactId: id,
                        ...(artifact.currentVersion === null
                          ? {}
                          : { versionId: artifact.currentVersion.id }),
                        anchor: { type: "general" },
                        body,
                      });
                    }}
                  />,
                ];
              })}
            </ol>
            {texts.length === 0 ? null : (
              <Section title="Annotations">
                <ul
                  className="ui-section-body ar-annotations"
                  aria-label="Annotations on the board"
                >
                  {texts.map((entry) => (
                    <li key={entry.id}>
                      <strong>{entry.kind}</strong> {entry.text}
                    </li>
                  ))}
                </ul>
              </Section>
            )}
            <Section title="Board comments">
              {boardLevel.length === 0 ? (
                <State kind="empty">No board comments.</State>
              ) : null}
              <div className="ui-section-body ar-outline-body">
                {boardLevel.length === 0 ? null : (
                  <ul className="ar-threads" aria-label="Board threads">
                    {boardLevel.map((thread) => (
                      <ThreadCard
                        key={thread.id}
                        thread={thread}
                        index={null}
                        selected={false}
                        currentVersion={null}
                        onSelect={noop}
                      />
                    ))}
                  </ul>
                )}
                <Composer
                  label="Comment on the board"
                  compact
                  pending={create.isPending}
                  onSubmit={(body) => {
                    create.mutate({
                      board: slug,
                      anchor: { type: "board", page: 0, x: 0, y: 0 },
                      body,
                    });
                  }}
                />
              </div>
            </Section>
            <BoardBacklinks slug={slug} />
          </main>
        );
      }}
    </LoadingBlock>
  );
}
