import {
  ButtonLink,
  Chip,
  HeaderBar,
  Section,
  State,
} from "@shepherdjerred/console-ui";
import { noop } from "#client/lib/noop.ts";
import { RouterLink } from "@shepherdjerred/console-client";
import { useParams } from "@tanstack/react-router";
import { slugOf } from "#client/search.ts";
import { displayBoardTitle } from "./inbox-table.tsx";
import { useCreateThread } from "#client/data/mutations.ts";
import { useLiveUpdates } from "#client/data/live.ts";
import { useBoard, useBoardThreads } from "#client/data/queries.ts";
import { Composer } from "#client/threads/composer.tsx";
import { ThreadCard } from "#client/threads/thread-card.tsx";
import { WaitingHeader } from "#client/threads/thread-panel.tsx";
import { KIND_LABEL } from "#client/canvas/placeholder.tsx";

/**
 * The accessible way to review a board: frames and threads as one nested
 * list, every action a plain button or link in reading order.
 */
export function OutlinePage(): React.JSX.Element {
  const slug = slugOf(useParams({ strict: false }));
  useLiveUpdates(slug);
  const board = useBoard(slug);
  const threads = useBoardThreads(slug);
  const create = useCreateThread();

  if (board.data === undefined)
    return (
      <main id="content" tabIndex={-1}>
        <title>Outline · Artifacts</title>
        <HeaderBar title="Outline" />
        <State kind={board.isError ? "error" : "loading"}>
          {board.isError ? board.error.message : "Loading…"}
        </State>
      </main>
    );

  const { index, artifacts } = board.data;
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
  const byId = new Map(artifacts.map((artifact) => [artifact.id, artifact]));
  const all = threads.data ?? [];
  const boardLevel = all.filter((thread) => thread.artifactId === null);

  const boardHeading = displayBoardTitle(
    board.data.board.title,
    board.data.board.slug,
  );

  return (
    <main id="content" tabIndex={-1}>
      <title>{`${boardHeading} outline · Artifacts`}</title>
      <HeaderBar
        title={boardHeading}
        actions={
          <ButtonLink render={<RouterLink href={`/b/${slug}?view=canvas`} />}>
            Visual board
          </ButtonLink>
        }
      />
      <div className="ui-section-body ar-outline-summary">
        {board.data.board.description === "" ? null : (
          <p className="ui-muted">{board.data.board.description}</p>
        )}
        <WaitingHeader scope={{ type: "board", board: slug }} />
      </div>
      <ol className="ar-outline-list" role="list" aria-label="Frames">
        {index.order.flatMap((id) => {
          const artifact = byId.get(id);
          if (artifact === undefined) return [];
          const own = all.filter((thread) => thread.artifactId === id);
          const openCount = own.filter(
            (thread) => thread.state === "open",
          ).length;
          return [
            <li key={id} data-testid="outline-frame">
              <Section
                title={
                  <span className="ar-outline-head">
                    <Chip>{KIND_LABEL[artifact.kind]}</Chip>
                    <RouterLink className="ar-outline-title" href={`/a/${id}`}>
                      {artifact.title}
                    </RouterLink>
                  </span>
                }
                actions={
                  <ButtonLink render={<RouterLink href={`/a/${id}`} />}>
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
                  {own.length === 0 ? null : (
                    <ul
                      className="ar-threads"
                      aria-label={`Threads on ${artifact.title}`}
                    >
                      {own.map((thread, position) => (
                        <ThreadCard
                          key={thread.id}
                          thread={thread}
                          index={position + 1}
                          selected={false}
                          currentVersion={
                            artifact.currentVersion?.number ?? null
                          }
                          onSelect={noop}
                        />
                      ))}
                    </ul>
                  )}
                  <Composer
                    label={`Comment on ${artifact.title}`}
                    compact
                    pending={create.isPending}
                    onSubmit={(body) => {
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
                  />
                </div>
              </Section>
            </li>,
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
    </main>
  );
}
