import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { MediaUser } from "#shared/contract.ts";
import type {
  IssueStateFilter,
  MediaIssueDetail,
  MediaIssueSummary,
} from "#shared/issues/contract.ts";
import { PageTitle } from "#client/components.tsx";
import { useUser } from "#client/shell/user.ts";
import { classNames } from "#client/ui/class-names.ts";
import { LoadError } from "#client/ui/feedback.tsx";
import { EmptyNote, Panel, SkeletonRows } from "#client/ui/panel.tsx";
import { fetchMediaIssues } from "./issue-api.ts";
import { IssueFilterBar } from "./issue-badges.tsx";
import { ManageIssueCard } from "./manage-triage-card.tsx";
import styles from "./issues.module.css";

const cx = classNames(styles);

const MANAGE_FILTERS: readonly { value: IssueStateFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "open", label: "Open" },
  { value: "active", label: "Active" },
  { value: "resolved", label: "Resolved" },
  { value: "wont_fix", label: "Won't fix" },
];

export function ManageIssuesView({
  user,
  initialItems,
  initialDetails,
}: {
  user: MediaUser;
  initialItems?: readonly MediaIssueSummary[] | undefined;
  initialDetails?: Readonly<Record<string, MediaIssueDetail>> | undefined;
}) {
  const [stateFilter, setStateFilter] = useState<IssueStateFilter>("active");

  const query = useQuery({
    queryKey: ["issues", "manage", stateFilter],
    queryFn: () => fetchMediaIssues({ scope: "all", state: stateFilter }),
    ...(initialItems === undefined
      ? {}
      : { initialData: { items: [...initialItems] } }),
  });

  const items = query.data?.items ?? [];
  const supportMode = user.issueWriter === "support";

  return (
    <>
      <PageTitle title="Issues triage">
        <p>
          Review member issue reports, inspect captured diagnostic snapshots,
          and jump directly to Interactive Search or subtitle replacement.
        </p>
        {supportMode && (
          <p>
            Review new reports in{" "}
            <a href="https://support.tailnet-1a49.ts.net/?product=media">
              the Media Support queue
            </a>
            .
          </p>
        )}
      </PageTitle>
      <Panel
        title={supportMode ? "Earlier library issues" : "Library issue queue"}
        description={
          supportMode
            ? "Earlier issue notes, snapshots, and repair links are available here."
            : "Every issue captures a transactional snapshot of intents, published assets, subtitles, transfers, Plex bindings, and recent operations."
        }
      >
        <IssueFilterBar
          filters={MANAGE_FILTERS}
          activeFilter={stateFilter}
          ariaLabel="Filter issues by state"
          fetching={query.isFetching}
          onSelect={setStateFilter}
          onRefresh={() => {
            void query.refetch();
          }}
        />

        {query.isPending && (
          <SkeletonRows label="Loading library issues" rows={4} />
        )}
        {query.error !== null && (
          <LoadError
            what="Library issues"
            error={query.error}
            retry={() => {
              void query.refetch();
            }}
          />
        )}
        {query.data !== undefined && items.length === 0 && (
          <EmptyNote>No library issues match this filter.</EmptyNote>
        )}
        {items.length > 0 && (
          <ul className={cx("list")}>
            {items.map((issue) => (
              <ManageIssueCard
                key={issue.id}
                user={user}
                issue={issue}
                initialDetail={initialDetails?.[issue.id]}
              />
            ))}
          </ul>
        )}
      </Panel>
    </>
  );
}

export function ManageIssuesPage() {
  const user = useUser();
  return <ManageIssuesView user={user} />;
}
