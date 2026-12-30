import {
  CopyButton,
  DataTable,
  type DataTableColumn,
  isEditableTarget,
  RelativeTime,
  Section as SectionBlock,
  StatusGlyph,
  Chip,
} from "@shepherdjerred/console-ui";
import type {
  MonorepoCodeReview,
  MonorepoCodeReviewProvider,
} from "@shepherdjerred/ops-model/facets.ts";
import {
  APP_HOSTS,
  temporalWorkflowLink,
} from "@shepherdjerred/ops-model/tool-links.ts";
import { ExternalLinkIcon } from "lucide-react";
import { useCallback, useState } from "react";

import { Identifier } from "#client/visuals/identifier.tsx";
import { toneProps } from "#client/visuals/pill.ts";
import { formatValue } from "#shared/ops-format";

const COORDINATOR_LINK = temporalWorkflowLink("code-review-coordinator");
const COORDINATOR_CLI =
  "temporal workflow describe --workflow-id code-review-coordinator";

type ProviderStatusFilter = "all" | "ready" | "cooldown" | "standby";

const STATUS_SEVERITY: Record<
  MonorepoCodeReviewProvider["status"],
  "ok" | "warning" | "info"
> = {
  ready: "ok",
  cooldown: "warning",
  disabled: "warning",
  unknown: "warning",
  standby: "info",
};

function parseStatusFilter(value: string): ProviderStatusFilter {
  return value === "ready" || value === "cooldown" || value === "standby"
    ? value
    : "all";
}

function matchesStatusFilter(
  row: MonorepoCodeReviewProvider,
  filter: ProviderStatusFilter,
): boolean {
  if (filter === "all") return true;
  return filter === "cooldown"
    ? STATUS_SEVERITY[row.status] === "warning"
    : row.status === filter;
}

function poolStatusLabel(row: MonorepoCodeReviewProvider): string {
  if (row.status === "cooldown") {
    const hhmm = row.cooldownUntil?.slice(11, 16) ?? "";
    return hhmm === "" ? "Cooldown" : `Cooldown · ${hhmm} UTC`;
  }
  return `${row.status.slice(0, 1).toUpperCase()}${row.status.slice(1)}`;
}

function sortOrderForProvider(row: MonorepoCodeReviewProvider): number {
  return row.configuredWeight > 0 ? 0 : row.assignments7d > 0 ? 1 : 2;
}

function attemptTotal(row: MonorepoCodeReviewProvider): number {
  return row.completed7d + row.timedOut7d + row.usageLimited7d + row.skipped7d;
}

function formatAttemptBreakdown(row: MonorepoCodeReviewProvider): string {
  if (attemptTotal(row) === 0) return "—";
  const parts = [`${String(row.completed7d)} ok`];
  if (row.timedOut7d > 0) parts.push(`${String(row.timedOut7d)} timeout`);
  if (row.usageLimited7d > 0)
    parts.push(`${String(row.usageLimited7d)} limited`);
  if (row.skipped7d > 0) parts.push(`${String(row.skipped7d)} skip`);
  return parts.join(" · ");
}

function formatPct(numerator: number, denominator: number): string {
  return denominator <= 0
    ? "—"
    : `${String(Math.round((numerator / denominator) * 100))}%`;
}

function targetShare(row: MonorepoCodeReviewProvider): string {
  return row.targetShareRatio === null
    ? "standby"
    : `${String(Math.round(row.targetShareRatio * 100))}%`;
}

function buildProviderColumns(
  totalAssignments7d: number,
): readonly DataTableColumn<MonorepoCodeReviewProvider>[] {
  return [
    {
      key: "provider",
      header: "Provider",
      sortValue: (row) => row.displayName,
      render: (row) => (
        <div className="eng-pkg-cell">
          <span className="eng-pkg-name">{row.displayName}</span>
          <span className="eng-pkg-sub">
            <code>
              <Identifier value={row.id} />
            </code>
            <Chip severity={row.tier === "free" ? "ok" : "info"}>
              {row.tier === "free" ? "$0 free" : "Paid exception"}
            </Chip>
          </span>
        </div>
      ),
    },
    {
      key: "status",
      header: "Pool status",
      sortValue: (row) => `${String(sortOrderForProvider(row))}:${row.status}`,
      render: (row) => {
        const sev = STATUS_SEVERITY[row.status];
        return (
          <Chip
            {...toneProps(sev)}
            {...(row.cooldownUntil === null
              ? {}
              : { title: row.cooldownUntil })}
          >
            <StatusGlyph severity={sev} />
            {poolStatusLabel(row)}
          </Chip>
        );
      },
    },
    {
      key: "configuredWeight",
      header: "Weight & target",
      align: "right",
      sortValue: (row) => row.configuredWeight,
      exportValue: (row) => row.configuredWeight,
      render: (row) => (
        <div className="eng-pkg-cell">
          <span>{`${String(row.configuredWeight)} (${targetShare(row)})`}</span>
          <span className="eng-pkg-sub">
            {`score ${String(row.currentSmoothWeight)}`}
          </span>
        </div>
      ),
    },
    {
      key: "assignments7d",
      header: "Assignments (7d)",
      align: "right",
      sortValue: (row) => row.assignments7d,
      exportValue: (row) => row.assignments7d,
      render: (row) => {
        if (row.assignments7d === 0 || totalAssignments7d <= 0) {
          return formatValue(row.assignments7d, "count");
        }
        const pct = Math.round((row.assignments7d / totalAssignments7d) * 100);
        return `${formatValue(row.assignments7d, "count")} (${String(pct)}%)`;
      },
    },
    {
      key: "outcomes7d",
      header: "Attempt outcomes (7d)",
      sortValue: (row) => row.completed7d,
      exportValue: (row) => formatAttemptBreakdown(row),
      render: (row) => (
        <span className="eng-code-review-breakdown">
          {formatAttemptBreakdown(row)}
        </span>
      ),
    },
    {
      key: "completedShare",
      header: "Completed",
      align: "right",
      sortValue: (row) => {
        const total = attemptTotal(row);
        return total === 0 ? -1 : row.completed7d / total;
      },
      exportValue: (row) => formatPct(row.completed7d, attemptTotal(row)),
      render: (row) => formatPct(row.completed7d, attemptTotal(row)),
    },
    {
      key: "cooldowns7d",
      header: "Cooldowns (7d)",
      align: "right",
      sortValue: (row) => row.cooldowns7d,
      render: (row) => formatValue(row.cooldowns7d, "count"),
    },
  ];
}

function ProviderDetail({
  row,
  totalAssignments7d,
}: {
  readonly row: MonorepoCodeReviewProvider;
  readonly totalAssignments7d: number;
}): React.JSX.Element {
  const inspectCommand = `toolkit pr review list --provider ${row.id}`;
  const items: readonly {
    readonly term: string;
    readonly value: React.ReactNode;
  }[] = [
    {
      term: "Provider id",
      value: (
        <code>
          <Identifier value={row.id} />
        </code>
      ),
    },
    { term: "Tier", value: row.tier === "free" ? "$0 free" : "Paid exception" },
    { term: "Configured weight", value: String(row.configuredWeight) },
    { term: "Target share", value: targetShare(row) },
    {
      term: "Actual share (7d)",
      value: formatPct(row.assignments7d, totalAssignments7d),
    },
    { term: "Smooth weight score", value: String(row.currentSmoothWeight) },
    {
      term: "Cooldown until",
      value:
        row.cooldownUntil === null ? (
          "—"
        ) : (
          <RelativeTime value={row.cooldownUntil} />
        ),
    },
    {
      term: "Attempts (7d)",
      value: `${String(row.completed7d)} completed · ${String(row.timedOut7d)} timeout · ${String(row.usageLimited7d)} usage-limited · ${String(row.skipped7d)} skipped`,
    },
  ];
  return (
    <div className="eng-code-review-detail-wrap">
      <dl className="eng-code-review-detail">
        {items.map(({ term, value }) => (
          <div key={term}>
            <dt className="eng-code-review-term">{term}</dt>
            <dd className="eng-code-review-def">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="eng-cmd-row">
        <code className="eng-cmd-code">{inspectCommand}</code>
        <CopyButton
          text={inspectCommand}
          label={`Copy ${row.displayName} CLI`}
          variant="icon"
        />
      </div>
    </div>
  );
}

export function ProviderPoolSection({
  providers,
  totalAssignments7d,
}: {
  readonly providers: readonly MonorepoCodeReviewProvider[];
  readonly totalAssignments7d: number;
}): React.JSX.Element {
  const [statusFilter, setStatusFilter] = useState<ProviderStatusFilter>("all");
  const poolRef = useCallback((node: HTMLDivElement | null) => {
    if (node === null) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "/" || event.defaultPrevented) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (isEditableTarget(event.target)) return;
      const box = node.querySelector<HTMLInputElement>('input[type="search"]');
      if (box === null) return;
      event.preventDefault();
      box.focus();
      box.select();
    };
    node.ownerDocument.addEventListener("keydown", onKeyDown);
    return () => {
      node.ownerDocument.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  const filtered = providers.filter((r) =>
    matchesStatusFilter(r, statusFilter),
  );
  const columns = buildProviderColumns(totalAssignments7d);
  const countBy = (f: ProviderStatusFilter) =>
    providers.filter((row) => matchesStatusFilter(row, f)).length;

  return (
    <SectionBlock
      title="Provider pool"
      actions={
        <div className="eng-heading-links">
          <CopyButton
            text={COORDINATOR_CLI}
            label="Copy coordinator CLI"
            variant="text"
          />
          <a
            className="eng-ext-link"
            href={APP_HOSTS.flags}
            target="_blank"
            rel="noreferrer"
          >
            Flags weights
            <ExternalLinkIcon aria-hidden="true" />
          </a>
          <a
            className="eng-ext-link"
            href={COORDINATOR_LINK.url}
            target="_blank"
            rel="noreferrer"
          >
            Coordinator workflow
            <ExternalLinkIcon aria-hidden="true" />
          </a>
        </div>
      }
    >
      <div ref={poolRef}>
        <DataTable
          caption="PR code-review provider pool"
          hideCaption
          stack
          keyboardNavigation
          rows={filtered}
          totalCount={providers.length}
          countNoun={{ one: "provider", other: "providers" }}
          rowKey={(row) => row.id}
          rowLabel={(row) => row.displayName}
          columns={columns}
          initialCap={10}
          filters={[
            {
              key: "status",
              label: "Filter providers by status",
              value: statusFilter,
              defaultValue: "all",
              onChange: (next) => {
                setStatusFilter(parseStatusFilter(next));
              },
              options: [
                { value: "all", label: "All", count: providers.length },
                { value: "ready", label: "Ready", count: countBy("ready") },
                {
                  value: "cooldown",
                  label: "Attention",
                  count: countBy("cooldown"),
                },
                {
                  value: "standby",
                  label: "Standby",
                  count: countBy("standby"),
                },
              ],
            },
          ]}
          searchPlaceholder="Search provider or status… (/)"
          searchText={(row) =>
            `${row.displayName} ${row.id} ${row.tier} ${row.status}`
          }
          exportFilename="code-review-providers"
          emptyMessage="No PR code-review providers match this filter."
          renderExpanded={(row) => (
            <ProviderDetail row={row} totalAssignments7d={totalAssignments7d} />
          )}
        />
      </div>
    </SectionBlock>
  );
}

export function sortedProvidersFor(
  codeReview: MonorepoCodeReview,
): readonly MonorepoCodeReviewProvider[] {
  return [...codeReview.providers].sort((left, right) => {
    const diff = sortOrderForProvider(left) - sortOrderForProvider(right);
    if (diff !== 0) return diff;
    return (
      right.configuredWeight - left.configuredWeight ||
      right.assignments7d - left.assignments7d
    );
  });
}

export function totalAssignmentsFor(codeReview: MonorepoCodeReview): number {
  return codeReview.providers.reduce((sum, row) => sum + row.assignments7d, 0);
}
