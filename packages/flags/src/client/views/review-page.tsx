import {
  Button,
  FigureStrip,
  FilterBar,
  HeaderBar,
  Section,
  Select,
  State,
  StatusGlyph,
  filtersActive,
  type Figure,
  type PickerOptions,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { RefreshCwIcon } from "lucide-react";
import {
  useFlagExceptions,
  type FlagExceptionItem,
} from "@shepherdjerred/flags/client/management-api.ts";
import {
  FlagsReadFailure,
  FlagsRefreshNotice,
} from "@shepherdjerred/flags/client/query-state.tsx";
import {
  useReviewSearch,
  useSearchText,
  useUpdateSearch,
} from "@shepherdjerred/flags/client/router.tsx";
import {
  EXCEPTION_STATUS_LABEL,
  EXCEPTION_STATUS_ORDER,
  filterReviewItems,
  parseReviewStatusFilter,
  reviewCounts,
  reviewDeployments,
  utcToday,
  type ReviewCounts,
  type ReviewStatusFilter,
} from "./review-model.ts";
import { FlagsPolish } from "@shepherdjerred/flags/client/polish.tsx";
import { ReviewTable } from "./review-table.tsx";

function reviewFigures(counts: ReviewCounts): Figure[] {
  return [
    {
      label: "Product review",
      value: counts.byStatus.product_review,
      severity: counts.byStatus.product_review > 0 ? "warning" : "ok",
    },
    {
      label: "Overdue",
      value: counts.overdue,
      severity: counts.overdue > 0 ? "error" : "ok",
    },
    { label: "Implementing", value: counts.byStatus.implementing },
    { label: "Rollout gated", value: counts.byStatus.rollout_gated },
    { label: "Beta only", value: counts.byStatus.beta_only },
    { label: "Parked", value: counts.byStatus.parked },
    { label: "Entitlements", value: counts.byStatus.entitlement },
  ];
}

function statusOptions(counts: ReviewCounts, total: number): PickerOptions {
  return [
    {
      value: "actionable",
      label: "Actionable",
      detail: String(counts.actionable),
    },
    { value: "all", label: "All statuses", detail: String(total) },
    {
      label: "By status",
      options: EXCEPTION_STATUS_ORDER.map((status) => ({
        value: status,
        label: EXCEPTION_STATUS_LABEL[status],
        detail: String(counts.byStatus[status]),
      })),
    },
  ];
}

function deploymentOptions(
  deployments: readonly string[],
  selected: string,
): PickerOptions {
  const ids =
    selected !== "all" && !deployments.includes(selected)
      ? [selected, ...deployments]
      : deployments;
  return [
    { value: "all", label: "All deployments" },
    ...ids.map((id) => ({ value: id, label: id })),
  ];
}

function ReviewContents({
  items,
  today,
}: {
  readonly items: readonly FlagExceptionItem[];
  readonly today: string;
}): React.JSX.Element {
  const search = useReviewSearch();
  const updateSearch = useUpdateSearch();
  const [query, setQuery] = useSearchText("q", search.q ?? "");
  const status: ReviewStatusFilter = parseReviewStatusFilter(search.status);
  const deployment =
    search.deployment !== undefined && search.deployment.length > 0
      ? search.deployment
      : "all";
  const counts = reviewCounts(items, today);
  const deployments = reviewDeployments(items);
  const shown = filterReviewItems(items, { status, deployment, query, today });
  const active = filtersActive({
    search: query,
    filters: [
      { value: status, defaultValue: "actionable" },
      { value: deployment, defaultValue: "all" },
    ],
  });

  function setStatus(next: string): void {
    const parsed = parseReviewStatusFilter(next);
    updateSearch(
      { status: parsed === "actionable" ? undefined : parsed },
      { replace: true },
    );
  }

  function setDeployment(next: string): void {
    updateSearch(
      { deployment: next === "all" ? undefined : next },
      { replace: true },
    );
  }

  function clearFilters(): void {
    setQuery("");
    updateSearch(
      { status: undefined, deployment: undefined, q: undefined },
      { replace: true },
    );
  }

  const cliCommands = [
    { label: "Drift check", command: "toolkit flags diff" },
    ...(deployment === "all"
      ? []
      : [
          {
            label: "Inspect deployment",
            command: `toolkit flags get ${deployment} --json`,
          },
        ]),
    {
      label: "Apply reviewed batch",
      command: "toolkit flags apply --file reviewed.json",
    },
  ];

  return (
    <>
      <FigureStrip label="Exception summary" figures={reviewFigures(counts)} />
      <FlagsPolish.CliCommandStrip
        label="Review CLI commands"
        commands={cliCommands}
      />
      <Section title="Flag exceptions">
        <FilterBar
          search={{
            label: "Search exceptions",
            value: query,
            placeholder: "Filter by flag, reason, issue, or test site",
            onChange: setQuery,
          }}
          filters={
            <>
              <Select
                label="Lifecycle status"
                value={status}
                onValueChange={setStatus}
                options={statusOptions(counts, items.length)}
              />
              <Select
                label="Deployment"
                value={deployment}
                onValueChange={setDeployment}
                options={deploymentOptions(deployments, deployment)}
              />
            </>
          }
          count={{
            shown: shown.length,
            total: items.length,
            noun: { one: "exception", other: "exceptions" },
          }}
          active={active}
          onClear={clearFilters}
        />
        {items.length === 0 ? (
          <State kind="empty">
            No default-off or targeted flag exceptions are declared.
          </State>
        ) : shown.length === 0 ? (
          <State kind="empty">
            {status === "actionable" &&
            deployment === "all" &&
            query.trim().length === 0
              ? "No flags are awaiting product review or overdue."
              : "No exceptions match the current filters."}
          </State>
        ) : (
          <ReviewTable items={shown} today={today} />
        )}
      </Section>
    </>
  );
}

/** `/review`: default-off and targeted flag exceptions needing review or tracking. */
export function ReviewPage(): React.JSX.Element {
  const exceptions = useFlagExceptions();
  const state = Loaded.fromQuery(exceptions);
  const today = utcToday();
  const { map: mapLoaded } = Loaded;
  const counts = Loaded.getOrElse(
    mapLoaded(state, (data) => reviewCounts(data.items, today)),
    undefined,
  );

  function refresh(): void {
    void exceptions.refetch();
  }

  return (
    <main id="main">
      <HeaderBar
        title="Review"
        meta="Default-off and targeted boolean flag exceptions across every active deployment"
        actions={
          <>
            {counts === undefined ? null : (
              <StatusGlyph
                severity={
                  counts.overdue > 0
                    ? "error"
                    : counts.byStatus.product_review > 0
                      ? "warning"
                      : "ok"
                }
                label={
                  counts.actionable === 0
                    ? "Nothing due"
                    : `${String(counts.actionable)} actionable`
                }
              />
            )}
            <Button disabled={state.fetching} onClick={refresh}>
              <RefreshCwIcon aria-hidden="true" />
              Refresh
            </Button>
          </>
        }
      />
      <LoadingBlock
        values={{ exceptions: state }}
        fallback={<State kind="loading">Loading flag exceptions…</State>}
        renderError={(errors) => (
          <FlagsReadFailure
            label="Flag exceptions failed to load:"
            errors={errors}
            onRetry={refresh}
          />
        )}
      >
        {({ exceptions: data }, meta) => (
          <>
            {meta.errors.length > 0 && <FlagsRefreshNotice />}
            <ReviewContents items={data.items} today={today} />
          </>
        )}
      </LoadingBlock>
    </main>
  );
}
