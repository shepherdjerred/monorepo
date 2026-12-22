import { Button, Chip } from "@shepherdjerred/console-ui";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  PinIcon,
} from "lucide-react";
import { RouterLink } from "@shepherdjerred/console-client";
import type { InboxBoard } from "#client/data/api.ts";
import { useArchive, useSetKeep } from "#client/data/mutations.ts";
import { expiryNote } from "#client/lib/expiry.ts";
import { formatAge, formatBytes } from "#client/lib/format.ts";
import type { InboxTab } from "#client/search.ts";

const UPPERCASE_WORDS = new Set([
  "pr",
  "ui",
  "ux",
  "ci",
  "cd",
  "tsmc",
  "ssd",
  "sql",
  "api",
  "url",
  "pdf",
  "html",
  "css",
  "k8s",
  "dns",
  "tls",
  "ai",
  "mcp",
  "cli",
  "tui",
  "e2e",
  "rfc",
  "s3",
]);

export type SortKey = "title" | "artifacts" | "activity" | "size" | "threads";
export type SortDir = "asc" | "desc";

/** Humanizes legacy boards whose title was saved verbatim as their kebab-case slug. */
export function displayBoardTitle(title: string, slug: string): string {
  if (title !== slug || !title.includes("-")) return title;
  return title
    .split("-")
    .filter(Boolean)
    .map((part) => {
      const lower = part.toLowerCase();
      if (UPPERCASE_WORDS.has(lower)) return lower.toUpperCase();
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(" ");
}

export function inTab(board: InboxBoard, tab: InboxTab): boolean {
  const archived = board.archivedAt !== null;
  switch (tab) {
    case "review":
      return (
        !archived && (board.needsReviewCount > 0 || board.unhandledCount > 0)
      );
    case "active":
      return !archived;
    case "kept":
      return !archived && board.keep;
    case "archived":
      return archived;
  }
}

export function matchesQuery(board: InboxBoard, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle === "") return true;
  const haystacks = [
    board.title,
    displayBoardTitle(board.title, board.slug),
    board.slug,
    board.description,
    board.owner?.name ?? "",
    board.owner?.device ?? "",
    board.owner?.branch ?? "",
  ];
  return haystacks.some((value) => value.toLowerCase().includes(needle));
}

export function compareBoards(
  a: InboxBoard,
  b: InboxBoard,
  key: SortKey,
  dir: SortDir,
): number {
  let diff = 0;
  switch (key) {
    case "title":
      diff = displayBoardTitle(a.title, a.slug).localeCompare(
        displayBoardTitle(b.title, b.slug),
        undefined,
        { numeric: true, sensitivity: "base" },
      );
      break;
    case "artifacts":
      diff = a.artifactCount - b.artifactCount;
      break;
    case "activity":
      diff = Date.parse(a.lastActivityAt) - Date.parse(b.lastActivityAt);
      break;
    case "size":
      diff = a.totalBytes - b.totalBytes;
      break;
    case "threads":
      diff =
        a.unhandledCount - b.unhandledCount ||
        a.openThreadCount - b.openThreadCount;
      break;
  }
  return dir === "asc" ? diff : -diff;
}

function OwnerCell({
  owner,
}: {
  readonly owner: InboxBoard["owner"];
}): React.JSX.Element {
  if (owner === null) return <span className="ui-muted">–</span>;
  const live = owner.status === "active" || owner.status === "waiting";
  const label =
    owner.device !== null && owner.device !== ""
      ? `${owner.name} · ${owner.device}`
      : owner.name;
  const inner = (
    <span className="ar-owner-pill" data-live={live}>
      {live ? (
        <span className="ar-dot ar-panel-dot" aria-hidden="true" />
      ) : null}
      <span className="ui-truncate">{label}</span>
    </span>
  );
  if (owner.agentUrl !== null) {
    return (
      <a
        className="ar-owner-link"
        href={owner.agentUrl}
        target="_blank"
        rel="noreferrer noopener"
        title={owner.branch === null ? label : `${label} (${owner.branch})`}
      >
        {inner}
      </a>
    );
  }
  return inner;
}

function InboxRow({
  board,
  onArchive,
}: {
  readonly board: InboxBoard;
  readonly onArchive: (board: InboxBoard) => void;
}): React.JSX.Element {
  const keep = useSetKeep();
  const archive = useArchive();
  const expiry = expiryNote(board);
  const archived = board.archivedAt !== null;
  const heading = displayBoardTitle(board.title, board.slug);
  return (
    <tr data-testid="inbox-row">
      <th scope="row" className="ui-fill" data-label="Board">
        <div className="ar-inbox-board-stack">
          <RouterLink
            className="ui-row-link ui-truncate"
            href={`/b/${board.slug}`}
            title={board.slug}
          >
            {heading}
          </RouterLink>
          {board.description === "" ? null : (
            <span className="ar-inbox-desc ui-truncate">
              {board.description}
            </span>
          )}
        </div>
      </th>
      <td data-label="Owner">
        <OwnerCell owner={board.owner} />
      </td>
      <td data-label="Artifacts">
        {board.artifactCount}{" "}
        {board.artifactCount === 1 ? "artifact" : "artifacts"}
      </td>
      <td data-label="Last active">{formatAge(board.lastActivityAt)}</td>
      <td className="ui-num" data-label="Size">
        {board.totalBytes > 0 ? formatBytes(board.totalBytes) : "–"}
      </td>
      <td data-label="Threads">
        {board.openThreadCount > 0 ? (
          board.unhandledCount > 0 ? (
            <Chip severity="warning">
              {`${String(board.openThreadCount)} open, ${String(board.unhandledCount)} unanswered`}
            </Chip>
          ) : (
            `${String(board.openThreadCount)} open`
          )
        ) : (
          "–"
        )}
      </td>
      <td data-label="Expires">
        {expiry === null ? (
          <Chip severity="ok">Kept</Chip>
        ) : (
          <span data-testid="expiry">
            {expiry.amber ? (
              <Chip severity="warning">{expiry.text}</Chip>
            ) : (
              <span className="ar-inbox-expiry-muted">{expiry.text}</span>
            )}
          </span>
        )}
      </td>
      <td data-label="Actions">
        <div className="ui-chips">
          {archived ? null : (
            <Button
              aria-pressed={board.keep}
              disabled={keep.isPending}
              onClick={() => {
                keep.mutate({ slug: board.slug, keep: !board.keep });
              }}
            >
              <PinIcon aria-hidden="true" />
              {board.keep ? "Kept" : "Keep"}
            </Button>
          )}
          {archived ? (
            <Button
              disabled={archive.isPending}
              onClick={() => {
                archive.mutate({ slug: board.slug, archived: false });
              }}
            >
              <ArchiveRestoreIcon aria-hidden="true" />
              Restore
            </Button>
          ) : (
            <Button
              onClick={() => {
                onArchive(board);
              }}
            >
              <ArchiveIcon aria-hidden="true" />
              Archive
            </Button>
          )}
        </div>
      </td>
    </tr>
  );
}

function SortHeader({
  label,
  sortKey,
  currentKey,
  dir,
  numeric = false,
  onSort,
}: {
  readonly label: string;
  readonly sortKey: SortKey;
  readonly currentKey: SortKey;
  readonly dir: SortDir;
  readonly numeric?: boolean;
  readonly onSort: (key: SortKey) => void;
}): React.JSX.Element {
  const active = currentKey === sortKey;
  return (
    <th
      scope="col"
      className={numeric ? "ui-num" : undefined}
      aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : "none"}
    >
      <button
        type="button"
        className="ar-sort-btn"
        onClick={() => {
          onSort(sortKey);
        }}
      >
        <span>{label}</span>
        {active ? (
          dir === "asc" ? (
            <ArrowUpIcon aria-hidden="true" size={12} />
          ) : (
            <ArrowDownIcon aria-hidden="true" size={12} />
          )
        ) : null}
      </button>
    </th>
  );
}

export function InboxBoardTable({
  boards,
  sortKey,
  sortDir,
  onSort,
  onArchive,
}: {
  readonly boards: readonly InboxBoard[];
  readonly sortKey: SortKey;
  readonly sortDir: SortDir;
  readonly onSort: (key: SortKey) => void;
  readonly onArchive: (board: InboxBoard) => void;
}): React.JSX.Element {
  return (
    <div className="ui-table-scroll">
      <table className="ui-table" data-stack aria-label="Boards">
        <thead>
          <tr>
            <SortHeader
              label="Board"
              sortKey="title"
              currentKey={sortKey}
              dir={sortDir}
              onSort={onSort}
            />
            <th scope="col">Owner</th>
            <SortHeader
              label="Artifacts"
              sortKey="artifacts"
              currentKey={sortKey}
              dir={sortDir}
              onSort={onSort}
            />
            <SortHeader
              label="Last active"
              sortKey="activity"
              currentKey={sortKey}
              dir={sortDir}
              onSort={onSort}
            />
            <SortHeader
              label="Size"
              sortKey="size"
              currentKey={sortKey}
              dir={sortDir}
              numeric
              onSort={onSort}
            />
            <SortHeader
              label="Threads"
              sortKey="threads"
              currentKey={sortKey}
              dir={sortDir}
              onSort={onSort}
            />
            <th scope="col">Expires</th>
            <th scope="col">
              <span className="ui-sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {boards.map((board) => (
            <InboxRow key={board.id} board={board} onArchive={onArchive} />
          ))}
        </tbody>
      </table>
    </div>
  );
}
