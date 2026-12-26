import { useMemo, useState } from "react";
import { CornerDownRightIcon } from "lucide-react";
import {
  Button,
  Chip,
  ContextMenu,
  CopyButton,
  DataTable,
  RelativeTime,
  State,
  type DataTableColumn,
  type DataTableExportColumn,
} from "@shepherdjerred/console-ui";
import type { LinkItem } from "#shared/contract.ts";
import {
  describeDynamicKind,
  describeLinkKind,
  sourceKindIcon,
} from "./directory-sections.tsx";
import { LinkContextMenuItems } from "./link-context-menu.tsx";

function shortUrl(short: string): string {
  const origin = "location" in globalThis ? globalThis.location.origin : "";
  return new URL(`/${encodeURIComponent(short)}`, origin || "http://go").href;
}

type RowHandlers = {
  readonly onEdit: (item: LinkItem) => void;
  readonly onOverride: (item: LinkItem) => void;
  readonly onDelete: (item: LinkItem) => void;
  readonly onCopyShortlink?: (item: LinkItem) => void;
  readonly onCopyDestination?: (item: LinkItem) => void;
};

function RowActionsCell({
  item,
  writesEnabled,
  isDeleting,
  onEdit,
  onOverride,
  onDelete,
}: RowHandlers & {
  readonly item: LinkItem;
  readonly writesEnabled: boolean;
  readonly isDeleting: boolean;
}) {
  if (!writesEnabled) {
    return <span className="ui-muted">Read-only</span>;
  }
  if (item.kind === "manual") {
    return (
      <div className="golink-row-actions">
        <Button
          aria-label={`Edit go/${item.short}`}
          onClick={() => {
            onEdit(item);
          }}
        >
          Edit
        </Button>
        <Button
          variant="danger"
          aria-label={`Delete go/${item.short}`}
          disabled={isDeleting}
          onClick={() => {
            onDelete(item);
          }}
        >
          {isDeleting ? "Deleting…" : "Delete"}
        </Button>
      </div>
    );
  }
  return (
    <div className="golink-row-actions">
      <Button
        aria-label={`Override go/${item.short}`}
        onClick={() => {
          onOverride(item);
        }}
      >
        Override
      </Button>
    </div>
  );
}

const EXPORT_COLUMNS: readonly DataTableExportColumn<LinkItem>[] = [
  { key: "short", header: "Shortlink", value: (item) => `go/${item.short}` },
  { key: "targetUrl", header: "Destination", value: (item) => item.targetUrl },
  {
    key: "kind",
    header: "Source",
    value: (item) => describeLinkKind(item.kind),
  },
  {
    key: "clicks",
    header: "Clicks",
    value: (item) => (item.kind === "manual" ? (item.clicks ?? 0) : null),
  },
  {
    key: "lastClickedAt",
    header: "Last clicked",
    value: (item) =>
      item.kind === "manual" ? (item.lastClickedAt ?? null) : null,
  },
];

function parseLastClicked(item: LinkItem): number | null {
  if (
    item.kind !== "manual" ||
    item.lastClickedAt === undefined ||
    item.lastClickedAt === null
  ) {
    return null;
  }
  const timestamp = Date.parse(item.lastClickedAt);
  return Number.isNaN(timestamp) ? null : timestamp;
}

function buildLinkColumns(
  options: RowHandlers & {
    readonly writesEnabled: boolean;
    readonly deletingShort: string | null;
  },
): readonly DataTableColumn<LinkItem>[] {
  const { writesEnabled, deletingShort, onEdit, onOverride, onDelete } =
    options;
  return [
    {
      key: "short",
      header: "Shortlink",
      isRowHeader: true,
      sortValue: (item) => item.short,
      render: (item) => (
        <span className="golink-shortlink">
          <a href={`/${encodeURIComponent(item.short)}`}>go/{item.short}</a>
          <CopyButton
            text={shortUrl(item.short)}
            label={`Copy go/${item.short} URL`}
          />
        </span>
      ),
    },
    {
      key: "targetUrl",
      header: "Destination",
      fill: true,
      wrap: true,
      sortValue: (item) => item.targetUrl,
      render: (item) => (
        <>
          <a
            href={item.targetUrl}
            className="ui-truncate"
            title={item.targetUrl}
            rel="noreferrer"
          >
            {item.targetUrl}
          </a>
          {item.shadows !== undefined && (
            <span
              className="golink-shadow ui-muted"
              title={item.shadows.targetUrl}
            >
              <CornerDownRightIcon aria-hidden />
              <span className="ui-truncate">
                Overrides {describeDynamicKind(item.shadows.kind)}:{" "}
                {item.shadows.targetUrl}
              </span>
            </span>
          )}
        </>
      ),
    },
    {
      key: "kind",
      header: "Source",
      sortValue: (item) => describeLinkKind(item.kind),
      render: (item) => {
        const Icon = sourceKindIcon(item.kind);
        const detailTitle =
          item.detail === undefined || item.detail.length === 0
            ? {}
            : { title: item.detail };
        return (
          <Chip {...detailTitle}>
            <Icon aria-hidden />
            {describeLinkKind(item.kind)}
          </Chip>
        );
      },
    },
    {
      key: "clicks",
      header: "Clicks",
      align: "right",
      sortValue: (item) => (item.kind === "manual" ? (item.clicks ?? 0) : null),
      render: (item) =>
        item.kind === "manual" ? (
          <span
            title={
              item.createdBy === undefined || item.createdBy.length === 0
                ? undefined
                : `Created by ${item.createdBy}`
            }
          >
            {String(item.clicks ?? 0)}
          </span>
        ) : (
          <span
            className="ui-muted golink-none"
            aria-label="Not tracked for dynamic link"
          >
            —
          </span>
        ),
    },
    {
      key: "lastClickedAt",
      header: "Last clicked",
      sortValue: parseLastClicked,
      render: (item) => {
        const lastClicked = parseLastClicked(item);
        return lastClicked === null ? (
          <span className="ui-muted golink-none">—</span>
        ) : (
          <span className="ui-muted">
            <RelativeTime value={lastClicked} />
          </span>
        );
      },
    },
    {
      key: "actions",
      header: "Actions",
      align: "right",
      render: (item) => (
        <RowActionsCell
          item={item}
          writesEnabled={writesEnabled}
          isDeleting={deletingShort === item.short}
          onEdit={onEdit}
          onOverride={onOverride}
          onDelete={onDelete}
        />
      ),
    },
  ];
}

export function LinksTable({
  items,
  totalCount,
  writesEnabled,
  deletingShort,
  currentRowKey,
  onCurrentRowChange,
  onEdit,
  onOverride,
  onDelete,
  onCopyShortlink,
  onCopyDestination,
}: RowHandlers & {
  readonly items: readonly LinkItem[];
  readonly totalCount: number;
  readonly writesEnabled: boolean;
  readonly deletingShort: string | null;
  readonly currentRowKey?: string | undefined;
  readonly onCurrentRowChange?: ((key: string) => void) | undefined;
}) {
  const [contextKey, setContextKey] = useState<string | null>(null);
  const byShort = useMemo(
    () => new Map(items.map((item) => [item.short, item])),
    [items],
  );
  const contextItem = contextKey === null ? undefined : byShort.get(contextKey);

  const columns = useMemo(
    () =>
      buildLinkColumns({
        writesEnabled,
        deletingShort,
        onEdit,
        onOverride,
        onDelete,
      }),
    [deletingShort, onDelete, onEdit, onOverride, writesEnabled],
  );

  if (items.length === 0) {
    return (
      <State kind="empty">
        {totalCount === 0
          ? "No shortlinks yet."
          : "No shortlinks match the current filter."}
      </State>
    );
  }

  return (
    <ContextMenu
      label={
        contextItem === undefined
          ? "Link actions"
          : `Actions for go/${contextItem.short}`
      }
      targets="tr[data-key]"
      onOpenChange={(open, details) => {
        if (!open) return;
        const key =
          details.target instanceof HTMLElement
            ? (details.target.dataset["key"] ?? null)
            : null;
        setContextKey(key);
        if (key !== null) {
          onCurrentRowChange?.(key);
        }
      }}
      menu={
        contextItem === undefined ? null : (
          <LinkContextMenuItems
            item={contextItem}
            writesEnabled={writesEnabled}
            deletingShort={deletingShort}
            onEdit={onEdit}
            onOverride={onOverride}
            onDelete={onDelete}
            {...(onCopyShortlink === undefined ? {} : { onCopyShortlink })}
            {...(onCopyDestination === undefined ? {} : { onCopyDestination })}
          />
        )
      }
    >
      <DataTable
        caption="Shortlinks"
        hideCaption
        rows={items}
        rowKey={(item) => item.short}
        rowLabel={(item) => `go/${item.short}`}
        columns={columns}
        totalCount={totalCount}
        countNoun={{ one: "link", other: "links" }}
        exportFilename="golinks"
        exportColumns={EXPORT_COLUMNS}
        initialCap={100}
        stack
        keyboardNavigation
        currentRowKey={currentRowKey}
        onCurrentRowChange={onCurrentRowChange}
        onRowOpen={
          writesEnabled
            ? (item) => {
                if (item.kind === "manual") {
                  onEdit(item);
                } else {
                  onOverride(item);
                }
              }
            : undefined
        }
      />
    </ContextMenu>
  );
}
