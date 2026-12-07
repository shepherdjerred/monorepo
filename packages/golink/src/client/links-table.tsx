import {
  CommandIcon,
  CornerDownRightIcon,
  GlobeIcon,
  NetworkIcon,
  PencilIcon,
} from "lucide-react";
import {
  Button,
  Chip,
  CopyButton,
  RelativeTime,
  State,
} from "@shepherdjerred/console-ui";
import type { LinkItem, LinkKind } from "#shared/contract.ts";
import {
  describeDynamicKind,
  describeLinkKind,
} from "./directory-sections.tsx";

function SourceKindIcon({ kind }: { readonly kind: LinkKind }) {
  switch (kind) {
    case "manual": {
      return <PencilIcon aria-hidden />;
    }
    case "ingress": {
      return <NetworkIcon aria-hidden />;
    }
    case "site": {
      return <GlobeIcon aria-hidden />;
    }
    case "alias": {
      return <CornerDownRightIcon aria-hidden />;
    }
    case "shortcut": {
      return <CommandIcon aria-hidden />;
    }
  }
}

/** The URL a `go/<short>` link answers at, for the copy button. */
function shortUrl(short: string): string {
  const origin = "location" in globalThis ? globalThis.location.origin : "";
  return new URL(`/${encodeURIComponent(short)}`, origin || "http://go").href;
}

type RowHandlers = {
  readonly onEdit: (item: LinkItem) => void;
  readonly onOverride: (item: LinkItem) => void;
  readonly onDelete: (item: LinkItem) => void;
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

function LinkTableRow({
  item,
  writesEnabled,
  deletingShort,
  ...handlers
}: RowHandlers & {
  readonly item: LinkItem;
  readonly writesEnabled: boolean;
  readonly deletingShort: string | null;
}) {
  const detailTitle =
    item.detail === undefined || item.detail.length === 0
      ? {}
      : { title: item.detail };
  const lastClicked =
    item.lastClickedAt === undefined || item.lastClickedAt === null
      ? Number.NaN
      : Date.parse(item.lastClickedAt);

  return (
    <tr>
      <th scope="row">
        <span className="golink-shortlink">
          <a href={`/${encodeURIComponent(item.short)}`}>go/{item.short}</a>
          <CopyButton
            text={shortUrl(item.short)}
            label={`Copy go/${item.short} URL`}
          />
        </span>
      </th>

      <td
        className="ui-fill"
        data-label="Destination"
        {...(item.shadows === undefined ? {} : { "data-wrap": "" })}
      >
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
      </td>

      <td data-label="Source">
        <Chip {...detailTitle}>
          <SourceKindIcon kind={item.kind} />
          {describeLinkKind(item.kind)}
        </Chip>
      </td>

      <td
        className="ui-num"
        data-label="Clicks"
        title={
          item.createdBy === undefined || item.createdBy.length === 0
            ? undefined
            : `Created by ${item.createdBy}`
        }
      >
        {item.kind === "manual" ? (
          String(item.clicks ?? 0)
        ) : (
          <span
            className="ui-muted golink-none"
            aria-label="Not tracked for dynamic link"
          >
            —
          </span>
        )}
      </td>

      <td data-label="Last clicked" className="ui-muted">
        {item.kind === "manual" && !Number.isNaN(lastClicked) ? (
          <RelativeTime value={lastClicked} />
        ) : (
          <span className="golink-none">—</span>
        )}
      </td>

      <td data-label="Actions" className="golink-actions-cell">
        <RowActionsCell
          item={item}
          writesEnabled={writesEnabled}
          isDeleting={deletingShort === item.short}
          {...handlers}
        />
      </td>
    </tr>
  );
}

export function LinksTable({
  items,
  totalCount,
  writesEnabled,
  deletingShort,
  ...handlers
}: RowHandlers & {
  readonly items: readonly LinkItem[];
  readonly totalCount: number;
  readonly writesEnabled: boolean;
  readonly deletingShort: string | null;
}) {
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
    <div className="ui-table-scroll">
      <table className="ui-table" data-stack>
        <thead>
          <tr>
            <th scope="col">Shortlink</th>
            <th scope="col">Destination</th>
            <th scope="col">Source</th>
            <th scope="col" className="ui-num">
              Clicks
            </th>
            <th scope="col">Last clicked</th>
            <th scope="col">
              <span className="ui-sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <LinkTableRow
              key={item.short}
              item={item}
              writesEnabled={writesEnabled}
              deletingShort={deletingShort}
              {...handlers}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}
