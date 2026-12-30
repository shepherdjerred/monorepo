import type {
  ThreadView,
  VersionSummary,
} from "@shepherdjerred/artifacts/procedures";
import { CommentsPanel } from "#client/shell/comments-panel.tsx";
import type { usePanelState } from "#client/shell/panel-state.ts";
import { BoardBacklinks } from "#client/threads/board-backlinks.tsx";
import { Composer } from "#client/threads/composer.tsx";
import {
  ThreadList,
  type useThreadFilter,
} from "#client/threads/thread-panel.tsx";
import { VersionMeta } from "./focused-header.tsx";

export function FocusedComments({
  panel,
  boardSlug,
  artifactId,
  shown,
  latest,
  all,
  numbered,
  filter,
  onFilter,
  selectedId,
  onSelect,
  onViewVersion,
  pending,
  onGeneralComment,
}: {
  readonly panel: ReturnType<typeof usePanelState>;
  readonly boardSlug: string;
  readonly artifactId: string;
  readonly shown: VersionSummary;
  readonly latest: number;
  readonly all: readonly ThreadView[];
  readonly numbered: ReadonlyMap<string, number>;
  readonly filter: ReturnType<typeof useThreadFilter>[0];
  readonly onFilter: ReturnType<typeof useThreadFilter>[1];
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
  readonly onViewVersion: (number: number) => void;
  readonly pending: boolean;
  readonly onGeneralComment: (body: string) => void;
}): React.JSX.Element {
  const openCount = all.filter((thread) => thread.state === "open").length;
  return (
    <CommentsPanel
      state={panel}
      variant="docked"
      scope={{ artifactId }}
      openCount={openCount}
      header={<VersionMeta shown={shown} />}
      footer={
        <Composer
          label="General comment"
          placeholder="Add a general comment…"
          hideLabel
          pending={pending}
          onSubmit={onGeneralComment}
        />
      }
    >
      <ThreadList
        threads={all}
        filter={filter}
        onFilter={onFilter}
        selectedId={selectedId}
        onSelect={onSelect}
        currentVersion={latest}
        viewedVersion={shown.number}
        indexOf={(thread) => numbered.get(thread.id) ?? null}
        onViewVersion={onViewVersion}
        empty={
          filter === "open"
            ? "No open threads. Press C and click to comment."
            : "No threads here."
        }
      />
      <BoardBacklinks slug={boardSlug} />
    </CommentsPanel>
  );
}
