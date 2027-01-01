import { useSyncExternalStore, type ReactNode } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  DataTable,
  Panel,
  Select,
  type DataSort,
} from "@shepherdjerred/storm-theme/react";
import { PlayerSortFieldSchema } from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  DEFAULT_DIRECTORY_QUERY,
  DIRECTORY_PAGE_SIZES,
  directorySearch,
  parseDirectoryQuery,
  PLAYER_DIRECTORY_API_PATH,
  PlayerDirectoryResponseSchema,
  type DirectoryQuery,
  type PlayerDirectoryResponse,
} from "@shepherdjerred/storm-stats/shared/next/players-directory.ts";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import { EmptyState } from "@shepherdjerred/storm-stats/next/ui/states.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import { formatCount } from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { directoryColumns } from "./directory-columns.tsx";
import { DirectoryFilters } from "./filters.tsx";
import { Pagination } from "./pagination.tsx";

/** The frame's phone layout begins here. */
const PHONE = "(max-width: 650px)";

function usePhone(): boolean {
  return useSyncExternalStore(
    (changed) => {
      const media = matchMedia(PHONE);
      media.addEventListener("change", changed);
      return () => {
        media.removeEventListener("change", changed);
      };
    },
    () => matchMedia(PHONE).matches,
  );
}

const href = (query: DirectoryQuery) => `/players${directorySearch(query)}`;

function Results({
  data,
  query,
  onChange,
}: {
  readonly data: PlayerDirectoryResponse;
  readonly query: DirectoryQuery;
  readonly onChange: (change: Partial<DirectoryQuery>) => void;
}): ReactNode {
  const narrow = usePhone();
  const sort: DataSort = {
    column: query.sort,
    direction: query.dir === "asc" ? "ascending" : "descending",
  };
  if (data.total === 0)
    return (
      <EmptyState
        action={
          <SiteLink className="statsButton" href="/players">
            Show everyone
          </SiteLink>
        }
      >
        No players match.
      </EmptyState>
    );
  return (
    <>
      <p className="stormMuted" role="status">
        {formatCount(data.total, "player")}
      </p>
      <DataTable
        caption="Players"
        columns={directoryColumns({
          sort: query.sort,
          narrow,
          staff: data.items.some((entry) => entry.staff !== undefined),
          generatedAt: data.generatedAt,
        })}
        rows={data.items}
        rowKey={(entry) => entry.uuid}
        sort={sort}
        onSort={(next) => {
          onChange({
            sort: PlayerSortFieldSchema.parse(next.column),
            dir: next.direction === "ascending" ? "asc" : "desc",
          });
        }}
      />
      <div className="playersFooter">
        <Pagination
          page={data.page}
          pages={Math.ceil(data.total / data.pageSize)}
          hrefFor={(page) => href({ ...query, page })}
        />
        {data.total > DEFAULT_DIRECTORY_QUERY.pageSize ? (
          <Select
            label="Players per page"
            hideLabel
            value={String(query.pageSize)}
            options={[
              ...new Set([...DIRECTORY_PAGE_SIZES, query.pageSize]),
            ].map((size) => ({
              value: String(size),
              label: `${String(size)} per page`,
            }))}
            onChange={(size) => {
              onChange({ pageSize: Number(size) });
            }}
          />
        ) : null}
      </div>
    </>
  );
}

/** The list, with its filters, order and page kept in the address. */
export function Directory(): ReactNode {
  const search = useLocation({ select: (location) => location.searchStr });
  const navigate = useNavigate();
  const query = parseDirectoryQuery(new URLSearchParams(search));
  const result = useApiQuery(
    `${PLAYER_DIRECTORY_API_PATH}${directorySearch(query)}`,
    PlayerDirectoryResponseSchema,
    "public",
    { keepPreviousData: true },
  );
  // Any change but a page step starts again at the first page.
  const change = (next: Partial<DirectoryQuery>, replace = false) => {
    void navigate({
      href: href({ ...query, page: 1, ...next }),
      replace,
      resetScroll: false,
    });
  };
  return (
    <Panel>
      <DirectoryFilters query={query} onChange={change} />
      <QueryRegion query={result} label="Loading players">
        {(data) => <Results data={data} query={query} onChange={change} />}
      </QueryRegion>
    </Panel>
  );
}
