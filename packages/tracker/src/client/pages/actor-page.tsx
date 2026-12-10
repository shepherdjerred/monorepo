import { useQuery } from "@tanstack/react-query";
import { usePageSearch, useSearchWrite } from "#client/routes/navigation.tsx";
import { actorsSearch } from "#client/routes/search.ts";
import { RouterLink } from "@shepherdjerred/console-client";
import { ArrowDownWideNarrow, ArrowUpNarrowWide } from "lucide-react";
import {
  Button,
  Chip,
  CodeBlock,
  DataTable,
  DescriptionList,
  ExactTime,
  FigureStrip,
  RelativeTime,
  Section,
  Select,
} from "@shepherdjerred/console-ui";
import { api } from "#client/data/api.ts";
import {
  sortDirectionSummary,
  sortOptions,
} from "#client/controls/property-options.tsx";
import {
  listPageSize,
  useIssuePages,
} from "#client/issues/issue-list-query.ts";
import {
  defaultSortDirection,
  oppositeSortDirection,
  readDisplay,
  SortSchema,
  writeDisplay,
} from "#client/views/display-options.ts";
import { IssueListSchema } from "#shared/schema.ts";
import { Avatar, ErrorNotice } from "#client/ui/ui.tsx";
import { EventTimeline } from "./event-timeline.tsx";

export type ActorRecord = Awaited<
  ReturnType<typeof api.actors.list.query>
>[number];

type IssueLink = { identifier: string; title: string };

const issueColumns = [
  {
    key: "identifier",
    header: "Issue",
    render: (row: IssueLink) => (
      <RouterLink href={`/issues/${row.identifier}`}>
        {row.identifier}
      </RouterLink>
    ),
  },
  {
    key: "title",
    header: "Title",
    fill: true,
    render: (row: IssueLink) => row.title,
  },
];

/** One actor: facts, what they created and voted for, and their events. */
export function ActorPage({ actor }: { actor: ActorRecord }) {
  const key = actor.key;
  const search = usePageSearch(actorsSearch);
  const write = useSearchWrite();
  const display = readDisplay(search);
  const events = useQuery({
    queryKey: ["actor-events", key],
    queryFn: () => api.actors.activity.query({ actorKey: key, limit: 100 }),
  });
  // Paged like every other issue list, so edits reach these rows too.
  const created = useIssuePages(
    IssueListSchema.parse({
      creatorKey: key,
      includeArchived: true,
      sort: display.sort,
      dir:
        display.sortDir === defaultSortDirection(display.sort)
          ? undefined
          : display.sortDir,
      limit: listPageSize,
    }),
  );
  const votes = useQuery({
    queryKey: ["actor-votes", key],
    queryFn: () => api.actors.votes.query({ key }),
  });
  const SortDirection =
    display.sortDir === "desc" ? ArrowDownWideNarrow : ArrowUpNarrowWide;

  return (
    <>
      <FigureStrip
        label="Actor summary"
        figures={[
          { label: "Mutations", value: actor.seenCount },
          {
            label: "Created issues",
            value: created.hasMore
              ? `${String(created.items.length)}+`
              : created.items.length,
          },
          { label: "Votes", value: votes.data?.length ?? 0 },
        ]}
      />
      <Section title="Profile">
        <DescriptionList
          items={[
            {
              label: "Actor",
              value: (
                <span className="cell-mark">
                  <Avatar actor={actor} decorative />
                  {actor.name}
                </span>
              ),
            },
            { label: "Kind", value: <Chip>{actor.kind}</Chip> },
            { label: "Key", value: actor.key, mono: true },
            {
              label: "First seen",
              value: <ExactTime value={actor.firstSeenAt} year />,
            },
            {
              label: "Last seen",
              value: <RelativeTime value={actor.lastSeenAt} />,
            },
          ]}
        />
      </Section>
      <div className="ui-columns">
        <Section title="First metadata" headingLevel={3}>
          <CodeBlock
            label="First metadata"
            wrap
            code={JSON.stringify(actor.firstMetadata, null, 2)}
          />
        </Section>
        <Section title="Latest metadata" headingLevel={3}>
          <CodeBlock
            label="Latest metadata"
            wrap
            code={JSON.stringify(actor.metadata, null, 2)}
          />
        </Section>
      </div>
      <Section
        title="Created issues"
        count={created.items.length}
        actions={
          <>
            <Select
              id="actor-issues-sort"
              label="Sort created issues"
              value={display.sort}
              options={sortOptions}
              onValueChange={(value) => {
                write(writeDisplay(search, { sort: SortSchema.parse(value) }));
              }}
            />
            <Button
              aria-label={`Created issues sort direction: ${sortDirectionSummary(display.sort, display.sortDir)}`}
              onClick={() => {
                write(
                  writeDisplay(search, {
                    sortDir: oppositeSortDirection(display.sortDir),
                  }),
                );
              }}
            >
              <SortDirection size={14} aria-hidden="true" />
            </Button>
          </>
        }
        footer={
          created.hasMore ? (
            <Button disabled={created.loadingMore} onClick={created.loadMore}>
              {created.loadingMore ? "Loading…" : "Load more issues"}
            </Button>
          ) : undefined
        }
      >
        {created.error !== null && <ErrorNotice error={created.error} />}
        <DataTable
          caption="Created issues"
          hideCaption
          stack
          rows={created.items}
          rowKey={(issue) => issue.id}
          rowLabel={(issue) => issue.identifier}
          emptyMessage="No issues created."
          columns={issueColumns}
        />
        {created.moreError !== null && (
          <ErrorNotice error={created.moreError} />
        )}
      </Section>
      <Section title="Votes" count={votes.data?.length ?? 0}>
        {votes.error !== null && <ErrorNotice error={votes.error} />}
        <DataTable
          caption="Votes"
          hideCaption
          stack
          rows={votes.data ?? []}
          rowKey={(vote) => vote.identifier}
          emptyMessage="No votes."
          columns={[
            ...issueColumns,
            {
              key: "note",
              header: "Note",
              render: (vote) => vote.note ?? "",
            },
          ]}
        />
      </Section>
      <Section title="Activity" count={events.data?.length ?? 0}>
        {events.error !== null && <ErrorNotice error={events.error} />}
        {events.data !== undefined && (
          <EventTimeline events={events.data} label="Actor activity" />
        )}
      </Section>
    </>
  );
}
