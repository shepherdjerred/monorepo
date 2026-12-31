/** Finds players by dates, playtime, town and network. Staff listener only. */
import { useLocation, useRouter } from "@tanstack/react-router";
import { Panel } from "@shepherdjerred/storm-theme/react";
import { StaffQueryResponseSchema } from "@shepherdjerred/storm-stats/shared/staff-contract.ts";
import { ServerLayout } from "@shepherdjerred/storm-stats/next/server/layout.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import { QueryForm } from "./query-form.tsx";
import { QueryResults } from "./query-results.tsx";
import "./staff.css";

export function QueryPage() {
  const router = useRouter();
  const search = useLocation({ select: (location) => location.searchStr });
  const query = useApiQuery(
    `/api/staff/query${search}`,
    StaffQueryResponseSchema,
    "staff",
    { keepPreviousData: true },
  );
  return (
    <ServerLayout title="Player query">
      <Panel>
        <QueryForm
          key={search}
          search={search}
          onRun={(next) => {
            void router.navigate({ href: `/staff/query${next}` });
          }}
        />
      </Panel>
      <QueryRegion query={query} label="Running the query">
        {(data) => <QueryResults data={data} />}
      </QueryRegion>
    </ServerLayout>
  );
}
