import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  usePageSearch,
  useSearchText,
  useSearchWrite,
} from "#client/routes/navigation.tsx";
import {
  actorsSearch,
  ActorDirectorySortSchema,
} from "#client/routes/search.ts";
import { useRoute } from "#client/shell/route.ts";
import { RouterLink } from "@shepherdjerred/console-client";
import {
  Activity,
  ArrowDownAZ,
  CalendarPlus,
  Clock,
  Users,
} from "lucide-react";
import type { z } from "zod";
import {
  Chip,
  DataTable,
  FigureStrip,
  FilterBar,
  RelativeTime,
  Select,
  type PickerOption,
} from "@shepherdjerred/console-ui";
import { api } from "#client/data/api.ts";
import { Avatar, ErrorNotice } from "#client/ui/ui.tsx";
import { ActorsSkeleton } from "#client/ui/skeleton.tsx";
import { ActorPage, type ActorRecord } from "./actor-page.tsx";

type ActorDirectorySort = z.infer<typeof ActorDirectorySortSchema>;

const actorSortOptions: (PickerOption & { value: ActorDirectorySort })[] = [
  { value: "last-seen", label: "Last seen", icon: <Clock size={14} /> },
  {
    value: "mutations",
    label: "Most mutations",
    icon: <Activity size={14} />,
  },
  {
    value: "first-seen",
    label: "First seen",
    icon: <CalendarPlus size={14} />,
  },
  { value: "name", label: "Name (A–Z)", icon: <ArrowDownAZ size={14} /> },
  { value: "kind", label: "Kind", icon: <Users size={14} /> },
];

export function Actors() {
  const key = useRoute().actorKey;
  const actors = useQuery({
    queryKey: ["actors"],
    queryFn: () => api.actors.list.query(),
  });
  const actor = actors.data?.find((a) => a.key === key);
  return (
    <>
      {actors.error !== null && <ErrorNotice error={actors.error} />}
      {actors.data === undefined && actors.error === null ? (
        <ActorsSkeleton />
      ) : actor === undefined ? (
        <ActorDirectory actors={actors.data ?? []} />
      ) : (
        <ActorPage actor={actor} />
      )}
    </>
  );
}

function ActorDirectory({ actors }: { actors: readonly ActorRecord[] }) {
  const current = usePageSearch(actorsSearch);
  const write = useSearchWrite();
  const search = useSearchText(current.q ?? "", (value) => {
    write({ q: value === "" ? undefined : value }, { replace: true });
  });
  const query = search.text;
  const sort: ActorDirectorySort = current.actorSort ?? "last-seen";

  const sorted = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return actors
      .filter(
        (item) =>
          needle === "" ||
          item.name.toLowerCase().includes(needle) ||
          item.key.toLowerCase().includes(needle) ||
          item.kind.toLowerCase().includes(needle),
      )
      .toSorted((a, b) => {
        switch (sort) {
          case "last-seen": {
            return (
              b.lastSeenAt.localeCompare(a.lastSeenAt) ||
              a.key.localeCompare(b.key)
            );
          }
          case "mutations": {
            return b.seenCount - a.seenCount || a.key.localeCompare(b.key);
          }
          case "first-seen": {
            return (
              b.firstSeenAt.localeCompare(a.firstSeenAt) ||
              a.key.localeCompare(b.key)
            );
          }
          case "name": {
            return (
              a.name.toLowerCase().localeCompare(b.name.toLowerCase()) ||
              a.key.localeCompare(b.key)
            );
          }
          case "kind": {
            return (
              a.kind.localeCompare(b.kind) ||
              b.seenCount - a.seenCount ||
              a.key.localeCompare(b.key)
            );
          }
          default: {
            const exhaustive: never = directorySort;
            return exhaustive;
          }
        }
      });
  }, [actors, query, sort]);

  const kinds = kindFigures(actors);
  return (
    <>
      <FigureStrip label="Actor summary" figures={kinds} />
      <FilterBar
        search={{
          id: "actors-search",
          label: "Search actors",
          placeholder: "Search actors…",
          value: query,
          onChange: search.change,
        }}
        count={{
          shown: sorted.length,
          total: actors.length,
          noun: { one: "actor", other: "actors" },
        }}
        end={
          <Select
            id="actors-sort"
            label="Sort actors"
            value={sort}
            options={actorSortOptions}
            onValueChange={(value) => {
              const next = ActorDirectorySortSchema.parse(value);
              write({ actorSort: next === "last-seen" ? undefined : next });
            }}
          />
        }
      />
      <DataTable
        caption="Actors"
        hideCaption
        stack
        rows={sorted}
        rowKey={(actor) => actor.id}
        rowLabel={(actor) => actor.name}
        emptyMessage="No actors match."
        columns={[
          {
            key: "name",
            header: "Actor",
            render: (actor) => (
              <span className="cell-mark">
                <Avatar actor={actor} decorative />
                <RouterLink href={`/actors/${encodeURIComponent(actor.key)}`}>
                  {actor.name}
                </RouterLink>
              </span>
            ),
          },
          {
            key: "kind",
            header: "Kind",
            render: (actor) => <Chip>{actor.kind}</Chip>,
          },
          {
            key: "key",
            header: "Key",
            fill: true,
            render: (actor) => <code>{actor.key}</code>,
          },
          {
            key: "mutations",
            header: "Mutations",
            align: "right",
            render: (actor) => actor.seenCount,
          },
          {
            key: "last-seen",
            header: "Last seen",
            align: "right",
            render: (actor) => <RelativeTime value={actor.lastSeenAt} />,
          },
        ]}
      />
    </>
  );
}

function kindFigures(actors: readonly ActorRecord[]) {
  const count = (kind: string) => actors.filter((a) => a.kind === kind).length;
  return [
    { label: "Actors", value: actors.length },
    { label: "Humans", value: count("human") },
    { label: "Agents", value: count("agent") },
    { label: "Runners", value: count("runner") },
  ];
}
