/**
 * Learnings page (`/security/$project/learnings`).
 */
import {
  Button,
  Chip,
  FilterBar,
  RelativeTime,
  Section,
  State,
} from "@shepherdjerred/console-ui";
import {
  useRouteSearch,
  useSearchUpdate,
} from "@shepherdjerred/console-client";
import { Loaded } from "@shepherdjerred/loaded/index.ts";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useMemo, useState } from "react";
import type { LearningSummary } from "#shared/contract.ts";
import {
  actingActor,
  learningsInfiniteQuery,
  runSecurityMutation,
  submodulesQuery,
  viewerQuery,
} from "#client/api.ts";
import { ConfirmDeleteDialog } from "#client/dialogs/dialogs.tsx";
import { LearningFormDialog } from "#client/dialogs/secondary-dialogs.tsx";
import { actorLabel } from "#client/format.ts";
import { SecurityProjectShell } from "#client/layout.tsx";
import { securityLearningsSearch } from "#client/search.ts";
import {
  loadedFromInfiniteOutcome,
  LoadMoreBar,
  MarkdownContent,
  SecurityLoadError,
  SecurityRefreshWarning,
} from "#client/ui.tsx";

export type LearningsFilterState = {
  readonly q: string;
  readonly submodule: string;
  readonly tag: string;
};

export function filterLearnings(
  learnings: readonly LearningSummary[],
  filter: LearningsFilterState,
): readonly LearningSummary[] {
  const needle = filter.q.trim().toLowerCase();
  return learnings.filter((item) => {
    if (filter.submodule !== "" && item.submoduleSlug !== filter.submodule) {
      return false;
    }
    if (filter.tag !== "" && !item.tags.includes(filter.tag)) {
      return false;
    }
    if (needle !== "") {
      const hay = [
        item.title,
        item.body,
        item.submoduleName ?? "",
        ...item.tags,
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });
}

export function LearningsListView({
  learnings,
  filter,
  submodules,
  onPatchFilter,
  onEdit,
  onDelete,
}: {
  readonly learnings: readonly LearningSummary[];
  readonly filter: LearningsFilterState;
  readonly submodules: readonly {
    readonly slug: string;
    readonly name: string;
  }[];
  readonly onPatchFilter: (
    patch: Readonly<Record<string, string | undefined>>,
  ) => void;
  readonly onEdit: (learning: LearningSummary) => void;
  readonly onDelete: (learning: LearningSummary) => void;
}): React.JSX.Element {
  const allTags = useMemo(
    () =>
      [...new Set(learnings.flatMap((item) => item.tags))].toSorted((a, b) =>
        a.localeCompare(b),
      ),
    [learnings],
  );
  const visible = useMemo(
    () => filterLearnings(learnings, filter),
    [learnings, filter],
  );
  const hasFilters =
    filter.q !== "" || filter.submodule !== "" || filter.tag !== "";

  return (
    <>
      <FilterBar
        search={{
          label: "Search learnings",
          placeholder: "Search title, body, tags…",
          value: filter.q,
          onChange: (value) => {
            onPatchFilter({ q: value === "" ? undefined : value });
          },
        }}
        filters={
          <>
            {submodules.length > 0 ? (
              <select
                aria-label="Submodule filter"
                className="ui-field-control"
                value={filter.submodule}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  onPatchFilter({
                    submodule: value === "" ? undefined : value,
                  });
                }}
              >
                <option value="">All submodules</option>
                {submodules.map((sub) => (
                  <option key={sub.slug} value={sub.slug}>
                    {sub.name}
                  </option>
                ))}
              </select>
            ) : null}
            {allTags.length > 0 ? (
              <select
                aria-label="Tag filter"
                className="ui-field-control"
                value={filter.tag}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  onPatchFilter({ tag: value === "" ? undefined : value });
                }}
              >
                <option value="">All tags</option>
                {allTags.map((tag) => (
                  <option key={tag} value={tag}>
                    {tag}
                  </option>
                ))}
              </select>
            ) : null}
          </>
        }
        count={{
          shown: visible.length,
          total: learnings.length,
          noun: { one: "learning", other: "learnings" },
        }}
        active={hasFilters}
        onClear={() => {
          onPatchFilter({
            q: undefined,
            submodule: undefined,
            tag: undefined,
          });
        }}
      />
      {visible.length === 0 ? (
        <State kind="empty">
          {learnings.length === 0
            ? "No security learnings recorded yet. Add invariants or false-positive rationales to speed up future audits."
            : "No learnings match the current filters."}
        </State>
      ) : (
        <div>
          {visible.map((item) => (
            <article key={item.id} className="sec-learning-card">
              <div className="sec-learning-head">
                <h3 className="sec-learning-title">{item.title}</h3>
                <div className="sec-row-center">
                  <Button
                    type="button"
                    onClick={() => {
                      onEdit(item);
                    }}
                  >
                    <PencilIcon aria-hidden="true" />
                    Edit
                  </Button>
                  <Button
                    type="button"
                    variant="danger"
                    onClick={() => {
                      onDelete(item);
                    }}
                  >
                    <Trash2Icon aria-hidden="true" />
                    Delete
                  </Button>
                </div>
              </div>
              <div className="sec-finding-meta">
                {item.submoduleName === null ? (
                  <Chip>Project-wide</Chip>
                ) : (
                  <Chip>{item.submoduleName}</Chip>
                )}
                {item.tags.map((tag) => (
                  <Chip key={tag}>{tag}</Chip>
                ))}
                {item.actor === null ? null : (
                  <span>{actorLabel(item.actor)}</span>
                )}
                <RelativeTime value={item.updatedAt} />
              </div>
              <MarkdownContent content={item.body} />
            </article>
          ))}
        </div>
      )}
    </>
  );
}

export function ProjectLearningsPage({
  projectSlug,
}: {
  readonly projectSlug: string;
}): React.JSX.Element {
  const queryClient = useQueryClient();
  const search = useRouteSearch(securityLearningsSearch);
  const updateSearch = useSearchUpdate();
  const [addOpen, setAddOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<LearningSummary | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<LearningSummary | null>(
    null,
  );

  const query = useInfiniteQuery(
    learningsInfiniteQuery({ projectSlug, limit: 200 }),
  );
  const learnings = loadedFromInfiniteOutcome(query);
  const loaded = Loaded.getOrElse(learnings, null);
  const submodulesResult = useQuery(submodulesQuery(projectSlug));
  const submodules =
    Loaded.getOrElse(Loaded.fromQueryOutcome(submodulesResult), null) ?? [];
  const viewerResult = useQuery(viewerQuery());
  const actor = actingActor(
    Loaded.getOrElse(Loaded.fromQueryOutcome(viewerResult), null),
  );

  const filter: LearningsFilterState = {
    q: search.q ?? "",
    submodule: search.submodule ?? "",
    tag: search.tag ?? "",
  };

  return (
    <SecurityProjectShell
      projectSlug={projectSlug}
      tab="learnings"
      {...(loaded === null ? {} : { counts: { learnings: loaded.length } })}
      actions={
        <Button
          type="button"
          variant="primary"
          onClick={() => {
            setAddOpen(true);
          }}
        >
          <PlusIcon aria-hidden="true" />
          Add learning
        </Button>
      }
    >
      <title>{`Learnings · ${projectSlug} · Security · Hub`}</title>
      <Section
        title="Learnings"
        {...(loaded === null ? {} : { count: loaded.length })}
      >
        <LoadingBlock
          values={{ learnings }}
          fallback={<State kind="loading">Loading security learnings…</State>}
          renderError={(errors) => (
            <SecurityLoadError
              message={`Learnings unavailable: ${Loaded.messageOf(errors[0].error)}`}
              fetching={learnings.fetching}
              retry={() => {
                void query.refetch();
              }}
            />
          )}
        >
          {({ learnings: rows }, meta) => (
            <>
              <SecurityRefreshWarning errors={meta.errors} />
              <LearningsListView
                learnings={rows}
                filter={filter}
                submodules={submodules}
                onPatchFilter={(patch) => {
                  updateSearch(patch, { replace: true });
                }}
                onEdit={(item) => {
                  setEditTarget(item);
                }}
                onDelete={(item) => {
                  setDeleteTarget(item);
                }}
              />
              <LoadMoreBar
                hasNextPage={query.hasNextPage}
                fetching={query.isFetchingNextPage}
                onLoadMore={() => {
                  void query.fetchNextPage();
                }}
                label="Load more learnings"
              />
            </>
          )}
        </LoadingBlock>
      </Section>

      <LearningFormDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        actor={actor}
        projectSlug={projectSlug}
        submodules={submodules}
      />

      {editTarget === null ? null : (
        <LearningFormDialog
          key={editTarget.id}
          open
          onOpenChange={(open) => {
            if (!open) setEditTarget(null);
          }}
          actor={actor}
          projectSlug={projectSlug}
          submodules={submodules}
          initial={{
            id: editTarget.id,
            submoduleSlug: editTarget.submoduleSlug,
            submoduleName: editTarget.submoduleName,
            title: editTarget.title,
            body: editTarget.body,
            tags: editTarget.tags,
          }}
        />
      )}

      {deleteTarget === null ? null : (
        <ConfirmDeleteDialog
          open
          onOpenChange={(open) => {
            if (!open) setDeleteTarget(null);
          }}
          title={`Delete learning "${deleteTarget.title}"?`}
          description="This permanently removes this learning record."
          onConfirm={async () => {
            await runSecurityMutation(queryClient, "deleteLearning", {
              actor,
              id: deleteTarget.id,
            });
            setDeleteTarget(null);
          }}
        />
      )}
    </SecurityProjectShell>
  );
}
