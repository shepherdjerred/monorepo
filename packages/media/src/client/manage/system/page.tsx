import { useQuery } from "@tanstack/react-query";
import { SystemOverviewSchema } from "#shared/system/contract.ts";
import { readApi } from "#client/api.ts";
import { PageTitle } from "#client/components.tsx";
import { Button } from "#client/ui/button.tsx";
import { classNames } from "#client/ui/class-names.ts";
import { LoadError } from "#client/ui/feedback.tsx";
import { SkeletonRows } from "#client/ui/panel.tsx";
import { CollectorCard } from "./collector-card.tsx";
import { LibraryScanCard } from "./library-scan-card.tsx";
import { RetentionRulesCard } from "./retention-card.tsx";
import { RuntimeCard } from "./runtime-card.tsx";
import { StorageCard } from "./storage-card.tsx";
import styles from "./system.module.css";

const cx = classNames(styles);

/** Unified `/manage/system` operator control panel. */
export function SystemPage() {
  const system = useQuery({
    queryKey: ["manage-system"],
    queryFn: () => readApi("/manage/system", SystemOverviewSchema),
    refetchInterval: 30_000,
  });

  return (
    <div className={cx("root")}>
      <PageTitle title="System">
        <p>
          Automation runtime, disk usage, filesystem adoption, watch history
          collection, and stale-library age rules.
        </p>
      </PageTitle>

      {system.isPending && (
        <SkeletonRows label="Loading system overview" rows={4} />
      )}
      {system.error !== null && (
        <LoadError
          what="System overview"
          error={system.error}
          retry={() => {
            void system.refetch();
          }}
        />
      )}
      {system.data !== undefined && (
        <>
          <div className={cx("actionRow")}>
            <Button
              variant="quiet"
              disabled={system.isFetching}
              onClick={() => {
                void system.refetch();
              }}
            >
              {system.isFetching ? "Refreshing…" : "Refresh status"}
            </Button>
          </div>
          <div className={cx("grid")}>
            <RuntimeCard
              key={system.data.runtime.version}
              runtime={system.data.runtime}
            />
            <StorageCard capacity={system.data.capacity} />
            <LibraryScanCard />
            <CollectorCard
              collector={system.data.playbackCollector}
              activeDownloadCount={system.data.activeDownloadCount}
              openIssueCount={system.data.openIssueCount}
            />
          </div>
          <RetentionRulesCard
            key={system.data.retentionPolicy.updatedAt ?? "default"}
            policy={system.data.retentionPolicy}
          />
        </>
      )}
    </div>
  );
}
