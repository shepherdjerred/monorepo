import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { ArrowDownWideNarrow, ArrowUpNarrowWide } from "lucide-react";
import { z } from "zod";
import { api } from "#client/data/api.ts";
import {
  FigureStrip,
  FilterBar,
  Select,
  type PickerOption,
} from "@shepherdjerred/console-ui";
import { ErrorNotice } from "#client/ui/ui.tsx";
import { ActivitySkeleton } from "#client/ui/skeleton.tsx";
import { EventTimeline } from "./event-timeline.tsx";
import { withSearchParam } from "./search-params.ts";

const ActivitySortSchema = z.enum(["newest", "oldest"]);
type ActivitySort = z.infer<typeof ActivitySortSchema>;

const activitySortOptions: (PickerOption & { value: ActivitySort })[] = [
  {
    value: "newest",
    label: "Newest first",
    icon: <ArrowDownWideNarrow size={14} />,
  },
  {
    value: "oldest",
    label: "Oldest first",
    icon: <ArrowUpNarrowWide size={14} />,
  },
];

export function GlobalActivity() {
  const [params, setParams] = useSearchParams();
  const parsedSort = ActivitySortSchema.safeParse(params.get("sort"));
  const sort: ActivitySort = parsedSort.success ? parsedSort.data : "newest";
  const query = useQuery({
    queryKey: ["global-events"],
    queryFn: () => api.events.list.query({ limit: 100 }),
  });
  const events = useMemo(() => {
    if (query.data === undefined) {
      return;
    }
    return sort === "newest" ? query.data : [...query.data].reverse();
  }, [query.data, sort]);
  const figures = useMemo(() => {
    const data = query.data ?? [];
    return [
      { label: "Events", value: data.length },
      { label: "Actors", value: new Set(data.map((e) => e.actor.key)).size },
      {
        label: "Issues touched",
        value: new Set(
          data.flatMap((e) =>
            e.issueIdentifier === null ? [] : [e.issueIdentifier],
          ),
        ).size,
      },
    ];
  }, [query.data]);

  return (
    <>
      {query.data !== undefined && (
        <FigureStrip label="Activity summary" figures={figures} />
      )}
      <FilterBar
        end={
          <Select
            id="activity-sort"
            label="Sort activity"
            value={sort}
            options={activitySortOptions}
            onValueChange={(value) => {
              setParams(
                withSearchParam(
                  params,
                  "sort",
                  ActivitySortSchema.parse(value),
                  "newest",
                ),
                { preventScrollReset: true },
              );
            }}
          />
        }
        filters={<span className="muted">Latest 100 workspace events</span>}
      />
      {query.error !== null && <ErrorNotice error={query.error} />}
      {events === undefined ? (
        <ActivitySkeleton />
      ) : (
        <EventTimeline events={events} label="Workspace activity" />
      )}
    </>
  );
}
