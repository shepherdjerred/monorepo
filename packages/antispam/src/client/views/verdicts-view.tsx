import { useQuery } from "@tanstack/react-query";
import { DownloadIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";
import {
  Banner,
  Button,
  Chip,
  FigureStrip,
  FilterBar,
  HeaderBar,
  Section,
  Select,
  State,
  formatCount,
  formatPercent,
  type Figure,
} from "@shepherdjerred/console-ui";
import {
  ACTION_STATUS_FILTER_OPTIONS,
  ActionStatusFilterSchema,
  VERDICT_FILTER_OPTIONS,
  VerdictFilterSchema,
  errorMessage,
  modeSeverity,
  type ActionStatusFilterValue,
  type OverviewOutput,
  type VerdictFilterValue,
} from "@shepherdjerred/antispam/client/format.ts";
import { useTRPC } from "@shepherdjerred/antispam/client/trpc.ts";
import {
  NoticeBanner,
  type Notice,
} from "@shepherdjerred/antispam/client/views/notice-banner.tsx";
import { useVerdictMutations } from "@shepherdjerred/antispam/client/views/use-verdict-mutations.ts";
import { VerdictsTable } from "@shepherdjerred/antispam/client/views/verdicts-table.tsx";

export type VerdictsViewProps = {
  readonly verdict: VerdictFilterValue;
  readonly actionStatus: ActionStatusFilterValue;
  readonly onFiltersChange: (next: {
    readonly verdict: VerdictFilterValue;
    readonly actionStatus: ActionStatusFilterValue;
  }) => void;
};

function buildOverviewFigures(
  overview: OverviewOutput,
  corpus?: { readonly totalLabeled: number; readonly correctionsCount: number },
): readonly Figure[] {
  return [
    {
      label: "Mode",
      value: overview.flags.mode,
      hint: `${overview.flags.tier1Model} → ${overview.flags.tier2Model}`,
      severity: modeSeverity(overview.flags.mode),
    },
    { label: "Total verdicts", value: formatCount(overview.totalVerdicts) },
    {
      label: "Spam caught",
      value: formatCount(overview.spamCaught),
      severity: overview.spamCaught > 0 ? "warning" : "ok",
    },
    {
      label: "Shadow would move",
      value: formatCount(overview.shadowWouldMove),
      ...(overview.shadowWouldMove > 0 ? { severity: "warning" as const } : {}),
    },
    { label: "Moved", value: formatCount(overview.movedCount) },
    {
      label: "Rescued",
      value: formatCount(overview.rescuedCount),
      ...(overview.rescuedCount > 0 ? { severity: "info" as const } : {}),
    },
    {
      label: "False-positive rate",
      value: formatPercent(overview.falsePositiveRate),
      severity: overview.falsePositiveRate >= 0.05 ? "warning" : "ok",
    },
    ...(corpus === undefined
      ? []
      : [
          {
            label: "Corpus labeled",
            value: formatCount(corpus.totalLabeled),
            hint: `${formatCount(corpus.correctionsCount)} corrections`,
          },
        ]),
  ];
}

function OverviewStatusStrip({
  overview,
  corpus,
  isPending,
  isError,
  error,
}: {
  readonly overview: OverviewOutput | undefined;
  readonly corpus:
    | { readonly totalLabeled: number; readonly correctionsCount: number }
    | undefined;
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly error: unknown;
}): React.JSX.Element {
  if (isPending) {
    return <State kind="loading">Loading antispam overview…</State>;
  }
  if (overview === undefined) {
    return (
      <State kind="error">Failed to load overview: {errorMessage(error)}</State>
    );
  }
  return (
    <>
      {isError ? (
        <Banner severity="warning" role="status">
          Failed to refresh overview: {errorMessage(error)}. Showing the last
          loaded metrics.
        </Banner>
      ) : null}
      <FigureStrip
        label="Antispam overview"
        layout="wrap"
        figures={buildOverviewFigures(overview, corpus)}
      />
    </>
  );
}

export function VerdictsView({
  verdict,
  actionStatus,
  onFiltersChange,
}: VerdictsViewProps): React.JSX.Element {
  const trpc = useTRPC();
  const [notice, setNotice] = useState<Notice | null>(null);
  const [pendingVerdictId, setPendingVerdictId] = useState<string | null>(null);

  const overviewQuery = useQuery(trpc.overview.queryOptions());
  const corpusStatsQuery = useQuery(trpc.corpus.stats.queryOptions());
  const verdictsQuery = useQuery(
    trpc.verdicts.list.queryOptions({
      ...(verdict === "all" ? {} : { verdict }),
      ...(actionStatus === "all" ? {} : { actionStatus }),
    }),
  );

  const {
    reconcileMutation,
    undoMutation,
    rescueMutation,
    labelMutation,
    markNativeSpamMutation,
    isMutating,
  } = useVerdictMutations({ setNotice, setPendingVerdictId });

  const rows = verdictsQuery.data ?? [];
  const hasActiveFilters = verdict !== "all" || actionStatus !== "all";

  return (
    <main id="main">
      <title>Verdicts · Antispam</title>
      <HeaderBar
        title="Verdicts"
        meta={
          overviewQuery.data === undefined ? undefined : (
            <Chip
              label="Mode"
              value={overviewQuery.data.flags.mode}
              severity={modeSeverity(overviewQuery.data.flags.mode)}
            />
          )
        }
        actions={
          <div className="antispam-inline-row">
            <Button
              onClick={() => {
                globalThis.location.assign("/api/corpus/export.jsonl");
              }}
            >
              <DownloadIcon aria-hidden="true" />
              Export Corpus
            </Button>
            <Button
              variant="primary"
              disabled={reconcileMutation.isPending}
              onClick={() => {
                reconcileMutation.mutate({});
              }}
            >
              <RefreshCwIcon aria-hidden="true" />
              {reconcileMutation.isPending ? "Reconciling…" : "Reconcile now"}
            </Button>
          </div>
        }
      />

      <NoticeBanner
        notice={notice}
        onDismiss={() => {
          setNotice(null);
        }}
      />

      <OverviewStatusStrip
        overview={overviewQuery.data}
        corpus={corpusStatsQuery.data}
        isPending={overviewQuery.isPending}
        isError={overviewQuery.isError}
        error={overviewQuery.error}
      />

      <Section title="Recent verdicts" count={rows.length}>
        <FilterBar
          filters={
            <div className="antispam-inline-row">
              <Select
                label="Filter by verdict"
                value={verdict}
                options={VERDICT_FILTER_OPTIONS}
                onValueChange={(next) => {
                  onFiltersChange({
                    verdict: VerdictFilterSchema.parse(next),
                    actionStatus,
                  });
                }}
              />
              <Select
                label="Filter by action status"
                value={actionStatus}
                options={ACTION_STATUS_FILTER_OPTIONS}
                onValueChange={(next) => {
                  onFiltersChange({
                    verdict,
                    actionStatus: ActionStatusFilterSchema.parse(next),
                  });
                }}
              />
            </div>
          }
          count={{
            shown: rows.length,
            total: rows.length,
            noun: { one: "verdict", other: "verdicts" },
          }}
          active={hasActiveFilters}
          onClear={() => {
            onFiltersChange({ verdict: "all", actionStatus: "all" });
          }}
        />

        <VerdictsTable
          rows={rows}
          hasActiveFilters={hasActiveFilters}
          isPending={verdictsQuery.isPending}
          isError={verdictsQuery.isError}
          error={verdictsQuery.error}
          pendingVerdictId={pendingVerdictId}
          isMutating={isMutating}
          onUndo={(id) => {
            setPendingVerdictId(id);
            undoMutation.mutate({ id });
          }}
          onRescue={(id) => {
            setPendingVerdictId(id);
            rescueMutation.mutate({ id, allowScope: "sender" });
          }}
          onFlagSpam={(id) => {
            setPendingVerdictId(id);
            labelMutation.mutate({
              id,
              trueVerdict: "traditional_spam",
              applyAction: "mark_native_spam",
            });
          }}
          onMarkNativeSpam={(id) => {
            setPendingVerdictId(id);
            markNativeSpamMutation.mutate({ id });
          }}
          onLabel={(input) => {
            setPendingVerdictId(input.id);
            labelMutation.mutate(input);
          }}
          onNotice={(severity, text) => {
            setNotice({ severity, text });
          }}
        />
      </Section>
    </main>
  );
}
