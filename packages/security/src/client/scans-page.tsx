/**
 * Scan history page (`/security/$project/scans`).
 */
import {
  Button,
  Chip,
  DataTable,
  DescriptionList,
  RelativeTime,
  Section,
  Sheet,
  State,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded/index.ts";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { PlusIcon, Trash2Icon } from "lucide-react";
import { useMemo, useState } from "react";
import type { ScanSummary } from "#shared/contract.ts";
import {
  actingActor,
  runSecurityMutation,
  scansInfiniteQuery,
  viewerQuery,
} from "#client/api.ts";
import { ConfirmDeleteDialog } from "#client/dialogs/dialogs.tsx";
import { ScanFormDialog } from "#client/dialogs/secondary-dialogs.tsx";
import { actorLabel, scanKindLabel, shortCommit } from "#client/format.ts";
import { SecurityProjectShell } from "#client/layout.tsx";
import {
  loadedFromInfiniteOutcome,
  LoadMoreBar,
  MarkdownContent,
  SecurityLoadError,
  SecurityRefreshWarning,
} from "#client/ui.tsx";

function formatStatValue(value: unknown): string {
  if (typeof value === "string" || typeof value === "number") {
    return String(value);
  }
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return JSON.stringify(value);
}

export function ScansTableView({
  scans,
  onSelectScan,
}: {
  readonly scans: readonly ScanSummary[];
  readonly onSelectScan: (scan: ScanSummary) => void;
}): React.JSX.Element {
  const columns: readonly DataTableColumn<ScanSummary>[] = useMemo(
    () => [
      {
        key: "title",
        header: "Scan",
        isRowHeader: true,
        fill: true,
        sortValue: (row) => row.title,
        render: (row) => (
          <div className="sec-finding-cell">
            <button
              type="button"
              className="ui-row-link ui-btn"
              onClick={() => {
                onSelectScan(row);
              }}
            >
              {row.title}
            </button>
            <div className="sec-finding-meta">
              <Chip>{scanKindLabel(row.kind)}</Chip>
              {row.prNumber === null ? null : (
                <Chip>PR #{String(row.prNumber)}</Chip>
              )}
              {row.findingCount > 0 ? (
                <Chip label="Findings" value={row.findingCount} />
              ) : null}
            </div>
          </div>
        ),
      },
      {
        key: "commit",
        header: "Commit",
        sortValue: (row) => row.commit ?? "",
        render: (row) => (
          <span className="ui-mono ui-muted">
            {shortCommit(row.commit) ?? "—"}
          </span>
        ),
      },
      {
        key: "scope",
        header: "Scope",
        sortValue: (row) => row.scope,
        render: (row) => (
          <span className="ui-muted">
            {row.scope.trim() === "" ? "Project-wide" : row.scope}
          </span>
        ),
      },
      {
        key: "actor",
        header: "Actor",
        sortValue: (row) => (row.actor === null ? "" : actorLabel(row.actor)),
        render: (row) =>
          row.actor === null ? (
            <span className="ui-muted">—</span>
          ) : (
            <span>{actorLabel(row.actor)}</span>
          ),
      },
      {
        key: "startedAt",
        header: "When",
        align: "right",
        sortValue: (row) => Date.parse(row.startedAt),
        render: (row) => <RelativeTime value={row.startedAt} />,
      },
    ],
    [onSelectScan],
  );

  return (
    <DataTable
      caption="Security scan history"
      hideCaption
      rows={scans}
      rowKey={(row) => row.id}
      rowLabel={(row) => row.title}
      columns={columns}
      stack
      emptyMessage="No security scans logged for this project yet."
      renderExpanded={(row) => (
        <div className="ui-section-body sec-stack">
          <MarkdownContent
            content={row.summary}
            emptyText="No summary recorded for this scan."
          />
          {row.stats === null || Object.keys(row.stats).length === 0 ? null : (
            <DescriptionList
              label="Scan statistics"
              items={Object.entries(row.stats).map(([key, value]) => ({
                label: key,
                value: formatStatValue(value),
                mono: true,
              }))}
            />
          )}
        </div>
      )}
    />
  );
}

export function ProjectScansPage({
  projectSlug,
}: {
  readonly projectSlug: string;
}): React.JSX.Element {
  const queryClient = useQueryClient();
  const [logOpen, setLogOpen] = useState(false);
  const [selectedScan, setSelectedScan] = useState<ScanSummary | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ScanSummary | null>(null);

  const query = useInfiniteQuery(scansInfiniteQuery(projectSlug, 200));
  const scans = loadedFromInfiniteOutcome(query);
  const loaded = Loaded.getOrElse(scans, null);
  const viewerResult = useQuery(viewerQuery());
  const actor = actingActor(
    Loaded.getOrElse(Loaded.fromQueryOutcome(viewerResult), null),
  );

  return (
    <SecurityProjectShell
      projectSlug={projectSlug}
      tab="scans"
      {...(loaded === null ? {} : { counts: { scans: loaded.length } })}
      actions={
        <Button
          type="button"
          variant="primary"
          onClick={() => {
            setLogOpen(true);
          }}
        >
          <PlusIcon aria-hidden="true" />
          Log scan
        </Button>
      }
    >
      <title>{`Scan history · ${projectSlug} · Security · Hub`}</title>
      <Section
        title="Scan history"
        {...(loaded === null ? {} : { count: loaded.length })}
      >
        <LoadingBlock
          values={{ scans }}
          fallback={<State kind="loading">Loading scan history…</State>}
          renderError={(errors) => (
            <SecurityLoadError
              message={`Scan history unavailable: ${Loaded.messageOf(errors[0].error)}`}
              fetching={scans.fetching}
              retry={() => {
                void query.refetch();
              }}
            />
          )}
        >
          {({ scans: rows }, meta) => (
            <>
              <SecurityRefreshWarning errors={meta.errors} />
              <ScansTableView
                scans={rows}
                onSelectScan={(scan) => {
                  setSelectedScan(scan);
                }}
              />
              <LoadMoreBar
                hasNextPage={query.hasNextPage}
                fetching={query.isFetchingNextPage}
                onLoadMore={() => {
                  void query.fetchNextPage();
                }}
                label="Load more scans"
              />
            </>
          )}
        </LoadingBlock>
      </Section>

      <Sheet
        open={selectedScan !== null}
        onOpenChange={(open) => {
          if (!open) setSelectedScan(null);
        }}
        side="right"
        size="lg"
        title={selectedScan?.title ?? "Scan details"}
        {...(selectedScan === null
          ? {}
          : {
              actions: (
                <Button
                  type="button"
                  variant="danger"
                  onClick={() => {
                    setDeleteTarget(selectedScan);
                  }}
                >
                  <Trash2Icon aria-hidden="true" />
                  Delete scan
                </Button>
              ),
            })}
      >
        {selectedScan === null ? null : (
          <div className="sec-stack">
            <div className="ui-chips">
              <Chip>{scanKindLabel(selectedScan.kind)}</Chip>
              {selectedScan.prNumber === null ? null : (
                <Chip>PR #{String(selectedScan.prNumber)}</Chip>
              )}
              <Chip label="Findings" value={selectedScan.findingCount} />
            </div>
            <DescriptionList
              layout="rail"
              items={[
                {
                  label: "Commit",
                  value: shortCommit(selectedScan.commit) ?? "—",
                  mono: true,
                },
                {
                  label: "Scope",
                  value:
                    selectedScan.scope.trim() === ""
                      ? "Project-wide"
                      : selectedScan.scope,
                },
                {
                  label: "Actor",
                  value:
                    selectedScan.actor === null
                      ? "—"
                      : actorLabel(selectedScan.actor),
                },
                {
                  label: "Started",
                  value: <RelativeTime value={selectedScan.startedAt} />,
                },
                ...(selectedScan.finishedAt === null
                  ? []
                  : [
                      {
                        label: "Finished",
                        value: <RelativeTime value={selectedScan.finishedAt} />,
                      },
                    ]),
              ]}
            />
            <div className="sec-inspector-section">
              <div className="sec-inspector-heading">Summary</div>
              <MarkdownContent
                content={selectedScan.summary}
                emptyText="No summary provided."
              />
            </div>
            {selectedScan.stats === null ||
            Object.keys(selectedScan.stats).length === 0 ? null : (
              <div className="sec-inspector-section">
                <div className="sec-inspector-heading">Stats</div>
                <DescriptionList
                  layout="rail"
                  items={Object.entries(selectedScan.stats).map(
                    ([key, value]) => ({
                      label: key,
                      value: formatStatValue(value),
                      mono: true,
                    }),
                  )}
                />
              </div>
            )}
          </div>
        )}
      </Sheet>

      <ScanFormDialog
        open={logOpen}
        onOpenChange={setLogOpen}
        actor={actor}
        projectSlug={projectSlug}
      />

      {deleteTarget === null ? null : (
        <ConfirmDeleteDialog
          open
          onOpenChange={(open) => {
            if (!open) setDeleteTarget(null);
          }}
          title={`Delete scan "${deleteTarget.title}"?`}
          description="This removes the scan log entry. Findings recorded during this scan are preserved."
          onConfirm={async () => {
            await runSecurityMutation(queryClient, "deleteScan", {
              actor,
              id: deleteTarget.id,
            });
            setSelectedScan(null);
            setDeleteTarget(null);
          }}
        />
      )}
    </SecurityProjectShell>
  );
}
