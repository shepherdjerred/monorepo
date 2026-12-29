import { useState } from "react";
import {
  ArrowDownIcon,
  ArrowUpDownIcon,
  ArrowUpIcon,
  CopyIcon,
  DownloadIcon,
  EyeIcon,
  LayersIcon,
  TerminalIcon,
} from "lucide-react";
import {
  ContextMenu,
  MenuItem,
  MenuLinkItem,
  MenuSeparator,
  toast,
} from "@shepherdjerred/console-ui";
import { ChartRowGroup } from "./charts-table-rows.tsx";
import {
  buildHelmPullCommand,
  type ChartSort,
  type ChartSortKey,
  type ChartSummaryItem,
} from "./model.ts";

function SortableHeader({
  label,
  sortKey,
  sort,
  numeric = false,
  onSortChange,
}: {
  readonly label: string;
  readonly sortKey: ChartSortKey;
  readonly sort: ChartSort;
  readonly numeric?: boolean;
  readonly onSortChange: (key: ChartSortKey) => void;
}): React.JSX.Element {
  const active = sort.key === sortKey;
  const ariaSort = active
    ? sort.direction === "asc"
      ? "ascending"
      : "descending"
    : "none";
  const Icon = active
    ? sort.direction === "asc"
      ? ArrowUpIcon
      : ArrowDownIcon
    : ArrowUpDownIcon;

  return (
    <th
      scope="col"
      className={numeric ? "ui-num" : undefined}
      aria-sort={ariaSort}
    >
      <button
        type="button"
        className="ch-sort-btn"
        data-active={active ? "" : undefined}
        onClick={() => {
          onSortChange(sortKey);
        }}
      >
        <span>{label}</span>
        <Icon aria-hidden="true" className="ch-sort-icon" />
      </button>
    </th>
  );
}

async function copyWithToast(text: string, message: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast.notify(message);
  } catch {
    toast.error("Copy failed");
  }
}

function ChartContextMenuItems({
  chart,
  expanded,
  onInspectChart,
  onToggleExpand,
}: {
  readonly chart: ChartSummaryItem;
  readonly expanded: boolean;
  readonly onInspectChart: (name: string) => void;
  readonly onToggleExpand: (name: string) => void;
}): React.JSX.Element {
  return (
    <>
      <MenuItem
        icon={EyeIcon}
        onSelect={() => {
          onInspectChart(chart.name);
        }}
      >
        Inspect details
      </MenuItem>
      <MenuItem
        icon={LayersIcon}
        onSelect={() => {
          onToggleExpand(chart.name);
        }}
      >
        {expanded ? "Collapse releases" : "Expand releases"}
      </MenuItem>
      <MenuSeparator />
      <MenuItem
        icon={TerminalIcon}
        onSelect={() => {
          void copyWithToast(
            buildHelmPullCommand(chart.name, chart.latestVersion),
            `Copied helm pull for ${chart.name}`,
          );
        }}
      >
        Copy helm pull command
      </MenuItem>
      <MenuItem
        icon={CopyIcon}
        onSelect={() => {
          void copyWithToast(
            chart.latestDigest,
            `Copied SHA-256 for ${chart.name}`,
          );
        }}
      >
        Copy archive SHA-256
      </MenuItem>
      <MenuSeparator />
      <MenuLinkItem
        icon={DownloadIcon}
        href={`/${chart.latestUrl}`}
        render={<a href={`/${chart.latestUrl}`} download />}
      >
        Download .tgz
      </MenuLinkItem>
    </>
  );
}

export function ChartsTable({
  charts,
  expandedNames,
  activeChartName,
  sort,
  onSortChange,
  onToggleExpand,
  onInspectChart,
}: {
  readonly charts: readonly ChartSummaryItem[];
  readonly expandedNames: ReadonlySet<string>;
  readonly activeChartName?: string | null | undefined;
  readonly sort: ChartSort;
  readonly onSortChange: (key: ChartSortKey) => void;
  readonly onToggleExpand: (name: string) => void;
  readonly onInspectChart: (name: string, version?: string) => void;
}): React.JSX.Element {
  const [contextChartName, setContextChartName] = useState<string | null>(null);
  const contextChart =
    contextChartName === null
      ? undefined
      : charts.find((item) => item.name === contextChartName);

  return (
    <ContextMenu
      label={
        contextChart === undefined
          ? "Chart actions"
          : `Actions for ${contextChart.name}`
      }
      targets="[data-chart-row]"
      menu={
        contextChart === undefined ? null : (
          <ChartContextMenuItems
            chart={contextChart}
            expanded={expandedNames.has(contextChart.name)}
            onInspectChart={onInspectChart}
            onToggleExpand={onToggleExpand}
          />
        )
      }
      onOpenChange={(open, details) => {
        if (!open) {
          setContextChartName(null);
          return;
        }
        const name =
          details.target instanceof HTMLElement
            ? (details.target.dataset["chartRow"] ?? null)
            : null;
        setContextChartName(name);
      }}
    >
      <div
        className="ui-table-scroll"
        tabIndex={0}
        role="region"
        aria-label="Helm charts catalog"
      >
        <table className="ui-table" data-stack>
          <thead>
            <tr>
              <SortableHeader
                label="Chart"
                sortKey="name"
                sort={sort}
                onSortChange={onSortChange}
              />
              <th scope="col">Latest version</th>
              <th scope="col">Kind</th>
              <SortableHeader
                label="Releases"
                sortKey="releases"
                sort={sort}
                numeric
                onSortChange={onSortChange}
              />
              <SortableHeader
                label="Total size"
                sortKey="size"
                sort={sort}
                numeric
                onSortChange={onSortChange}
              />
              <th scope="col">Digest / fingerprint</th>
              <SortableHeader
                label="Published"
                sortKey="published"
                sort={sort}
                onSortChange={onSortChange}
              />
              <th scope="col" className="ui-num">
                Actions
              </th>
            </tr>
          </thead>
          <tbody>
            {charts.map((chart) => (
              <ChartRowGroup
                key={chart.name}
                chart={chart}
                expanded={expandedNames.has(chart.name)}
                isCurrent={activeChartName === chart.name}
                onToggleExpand={onToggleExpand}
                onInspectChart={onInspectChart}
              />
            ))}
          </tbody>
        </table>
      </div>
    </ContextMenu>
  );
}
