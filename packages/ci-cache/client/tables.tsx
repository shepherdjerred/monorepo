import { useMemo, useState } from "react";
import { CopyIcon, FilterIcon, TerminalIcon } from "lucide-react";
import {
  ContextMenu,
  DataTable,
  FigureStrip,
  MenuItem,
  MenuSeparator,
  Meter,
  RelativeTime,
  Section,
  StackedMeter,
  StatusGlyph,
  formatBytes,
  formatCount,
  formatPercent,
  type DataTableColumn,
  type StackedMeterSegment,
} from "@shepherdjerred/console-ui";
import {
  formatTtlDays,
  hitRateSeverity,
  storageWatermarkSeverity,
} from "./fixture.ts";
import { cliSummaryCommand, copyText, namespaceFilterFor } from "./helpers.ts";
import type {
  NamespaceFilter,
  SummaryNamespace,
  SummaryResponse,
} from "./types.ts";

/** "never" before the first hit, otherwise the age as of the summary. */
function LastSeen({
  epochSecs,
  generatedAt,
}: {
  epochSecs: number | null;
  generatedAt: number;
}) {
  return epochSecs === null || epochSecs <= 0 ? (
    "never"
  ) : (
    <RelativeTime value={epochSecs * 1000} now={generatedAt} />
  );
}

function protocolSegments(
  namespaces: readonly SummaryNamespace[],
): StackedMeterSegment[] {
  const totals = new Map<string, number>();
  for (const item of namespaces) {
    totals.set(
      item.protocol,
      (totals.get(item.protocol) ?? 0) + item.storedBytes,
    );
  }
  return [...totals.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([protocol, value]) => ({
      key: protocol,
      label: protocol,
      value,
    }));
}

export function CacheHeadline({ summary }: { summary: SummaryResponse }) {
  const { window24h } = summary;
  const hitSeverity = hitRateSeverity(
    window24h.hits,
    window24h.misses,
    window24h.hitRate,
  );
  const watermarkSeverity = storageWatermarkSeverity(
    summary.totalStoredBytes,
    summary.lowWatermarkBytes,
    summary.highWatermarkBytes,
  );
  const watermarkLabel = `${formatBytes(summary.highWatermarkBytes)} watermark / ${formatBytes(summary.quotaBytes)} quota`;
  const quotaPercent =
    summary.quotaBytes === 0
      ? 0
      : Math.round((summary.totalStoredBytes / summary.quotaBytes) * 100);
  const segments = useMemo(
    () => protocolSegments(summary.namespaces),
    [summary.namespaces],
  );

  return (
    <>
      <FigureStrip
        figures={[
          {
            label: "Hit rate (24h)",
            value:
              window24h.hits + window24h.misses === 0
                ? "—"
                : formatPercent(window24h.hitRate, 1),
            hint: `${formatCount(window24h.hits)} hits · ${formatCount(window24h.misses)} misses`,
            severity: hitSeverity,
          },
          {
            label: "Bytes served (24h)",
            value: formatBytes(window24h.bytesServed),
            hint: `+${formatBytes(window24h.bytesIngested)} ingested · ${formatCount(window24h.puts)} puts`,
          },
          {
            label: "Stored entries",
            value: formatCount(summary.totalEntries),
            hint: `${String(summary.namespaces.length)} namespaces · ${formatCount(window24h.evictions)} evicted (24h)`,
          },
          {
            label: "Storage used",
            value: formatBytes(summary.totalStoredBytes),
            hint: watermarkLabel,
            severity: watermarkSeverity,
          },
        ]}
      />
      <div className="ci-cache-capacity">
        <div className="ci-cache-capacity-row">
          <span className="ui-strong">PVC capacity</span>
          <Meter
            value={summary.totalStoredBytes}
            max={summary.highWatermarkBytes}
            severity={watermarkSeverity}
            label={`Stored bytes vs ${formatBytes(summary.highWatermarkBytes)} eviction watermark`}
            text={`${formatBytes(summary.totalStoredBytes)} / ${formatBytes(summary.highWatermarkBytes)}`}
          />
          <span className="ui-muted">
            Evicts at {formatBytes(summary.highWatermarkBytes)} down to{" "}
            {formatBytes(summary.lowWatermarkBytes)} ({String(quotaPercent)}% of{" "}
            {formatBytes(summary.quotaBytes)} quota)
          </span>
        </div>
        {segments.length > 0 ? (
          <StackedMeter
            label="Storage by protocol"
            segments={segments}
            format={formatBytes}
            block
          />
        ) : null}
      </div>
    </>
  );
}

function buildNamespaceColumns(options: {
  readonly generatedAt: number;
  readonly highWatermarkBytes: number;
  readonly onSelectNamespace?: ((next: NamespaceFilter) => void) | undefined;
}): readonly DataTableColumn<SummaryNamespace>[] {
  const { generatedAt, highWatermarkBytes, onSelectNamespace } = options;
  return [
    {
      key: "namespace",
      header: "Namespace",
      sortValue: (item) => item.namespace,
      render: (item) =>
        onSelectNamespace === undefined ? (
          <span className="ui-mono">{item.namespace}</span>
        ) : (
          <button
            type="button"
            className="ci-cache-link-btn ui-mono"
            onClick={() => {
              onSelectNamespace(namespaceFilterFor(item.namespace));
            }}
          >
            {item.namespace}
          </button>
        ),
    },
    {
      key: "protocol",
      header: "Protocol",
      sortValue: (item) => item.protocol,
      render: (item) => <span className="ui-muted">{item.protocol}</span>,
    },
    {
      key: "entries",
      header: "Entries",
      align: "right",
      sortValue: (item) => item.entries,
      render: (item) => formatCount(item.entries),
    },
    {
      key: "storedBytes",
      header: "Stored",
      align: "right",
      sortValue: (item) => item.storedBytes,
      exportValue: (item) => formatBytes(item.storedBytes),
      render: (item) => formatBytes(item.storedBytes),
    },
    {
      key: "share",
      header: "Share",
      sortValue: (item) => item.storedBytes,
      exportValue: (item) =>
        formatPercent(item.storedBytes / Math.max(highWatermarkBytes, 1), 1),
      render: (item) => (
        <Meter
          value={item.storedBytes}
          max={Math.max(highWatermarkBytes, 1)}
          severity="info"
          label={`${item.namespace} share of watermark`}
        />
      ),
    },
    {
      key: "ttl",
      header: "TTL",
      align: "right",
      sortValue: (item) => item.ttlSeconds,
      exportValue: (item) => formatTtlDays(item.ttlSeconds),
      render: (item) => (
        <span className="ui-muted">{formatTtlDays(item.ttlSeconds)}</span>
      ),
    },
    {
      key: "hitRate",
      header: "Hit rate (24h)",
      sortValue: (item) =>
        item.hits24h + item.misses24h === 0 ? -1 : item.hitRate24h,
      exportValue: (item) =>
        item.hits24h + item.misses24h === 0
          ? "No requests"
          : formatPercent(item.hitRate24h, 1),
      render: (item) => {
        const totalOps = item.hits24h + item.misses24h;
        const sev = hitRateSeverity(
          item.hits24h,
          item.misses24h,
          item.hitRate24h,
        );
        return totalOps === 0 ? (
          <span className="ui-zero">No requests</span>
        ) : (
          <span className="ci-cache-inline">
            <StatusGlyph severity={sev} hideLabel />
            <span className="ui-num">{formatPercent(item.hitRate24h, 1)}</span>
            <span className="ui-muted">
              ({formatCount(item.hits24h)}/{formatCount(totalOps)})
            </span>
          </span>
        );
      },
    },
    {
      key: "served",
      header: "Served (24h)",
      align: "right",
      sortValue: (item) => item.bytesServed24h,
      exportValue: (item) => formatBytes(item.bytesServed24h),
      render: (item) => formatBytes(item.bytesServed24h),
    },
    {
      key: "evictions",
      header: "Evicted (24h)",
      align: "right",
      sortValue: (item) => item.evictions24h,
      render: (item) => (
        <span className={item.evictions24h === 0 ? "ui-zero" : undefined}>
          {formatCount(item.evictions24h)}
        </span>
      ),
    },
    {
      key: "lastHit",
      header: "Last hit",
      align: "right",
      sortValue: (item) => item.lastAccessedAt ?? 0,
      render: (item) => (
        <span className="ui-muted">
          <LastSeen epochSecs={item.lastAccessedAt} generatedAt={generatedAt} />
        </span>
      ),
    },
  ];
}

export function NamespacesTable({
  namespaces,
  highWatermarkBytes,
  generatedAt,
  onSelectNamespace,
}: {
  namespaces: readonly SummaryNamespace[];
  highWatermarkBytes: number;
  generatedAt: number;
  onSelectNamespace?: ((next: NamespaceFilter) => void) | undefined;
}) {
  const [menuTarget, setMenuTarget] = useState<SummaryNamespace | null>(null);

  const columns = useMemo(
    () =>
      buildNamespaceColumns({
        generatedAt,
        highWatermarkBytes,
        onSelectNamespace,
      }),
    [generatedAt, highWatermarkBytes, onSelectNamespace],
  );

  return (
    <Section title="Namespaces" count={String(namespaces.length)}>
      <ContextMenu
        label={
          menuTarget === null
            ? "Namespace actions"
            : `Actions for ${menuTarget.namespace}`
        }
        targets="tr[data-key]"
        onOpenChange={(open, details) => {
          if (!open || !(details.target instanceof HTMLElement)) {
            setMenuTarget(null);
            return;
          }
          const key = details.target.dataset["key"];
          setMenuTarget(
            namespaces.find((item) => item.namespace === key) ?? null,
          );
        }}
        menu={
          menuTarget === null ? null : (
            <>
              {onSelectNamespace === undefined ? null : (
                <MenuItem
                  icon={FilterIcon}
                  onSelect={() => {
                    onSelectNamespace(namespaceFilterFor(menuTarget.namespace));
                  }}
                >
                  Scope to {menuTarget.namespace}
                </MenuItem>
              )}
              <MenuItem
                icon={CopyIcon}
                onSelect={() => {
                  copyText(menuTarget.namespace, "namespace");
                }}
              >
                Copy namespace
              </MenuItem>
              <MenuSeparator />
              <MenuItem
                icon={TerminalIcon}
                onSelect={() => {
                  copyText(
                    cliSummaryCommand(menuTarget.namespace),
                    "namespace jq command",
                  );
                }}
              >
                Copy CLI jq command
              </MenuItem>
            </>
          )
        }
      >
        <DataTable
          caption="Cache namespaces"
          hideCaption
          rows={namespaces}
          rowKey={(item) => item.namespace}
          rowLabel={(item) => item.namespace}
          columns={columns}
          defaultSort={{ key: "storedBytes", direction: "descending" }}
          exportFilename="ci-cache-namespaces"
          initialCap={Number.POSITIVE_INFINITY}
          emptyMessage="No namespaces match the current filter."
          stack
        />
      </ContextMenu>
    </Section>
  );
}
