import {
  Button,
  Chip,
  Dialog,
  DialogClose,
  HeaderBar,
  State,
  Tabs,
} from "@shepherdjerred/console-ui";
import { ArchiveIcon, ArchiveRestoreIcon, PinIcon } from "lucide-react";
import { useState } from "react";
import { RouterLink } from "@shepherdjerred/console-client";
import { useRouter, useSearch } from "@tanstack/react-router";
import { z } from "zod";
import type { InboxBoard } from "#client/data/api.ts";
import { useArchive, useSetKeep } from "#client/data/mutations.ts";
import { useInbox } from "#client/data/queries.ts";
import { useLiveUpdates } from "#client/data/live.ts";
import { expiryNote } from "#client/lib/expiry.ts";
import { formatAge, formatBytes } from "#client/lib/format.ts";

export type InboxTab = "review" | "active" | "kept" | "archived";
const TABS: readonly InboxTab[] = ["review", "active", "kept", "archived"];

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

const EMPTY: Readonly<Record<InboxTab, string>> = {
  review: "Nothing needs your review.",
  active: "No boards yet. Agents publish with toolkit artifacts publish.",
  kept: "No kept boards. Keep a board to stop it expiring.",
  archived: "No archived boards.",
};

function Row({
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
  return (
    <tr data-testid="inbox-row">
      <th scope="row" className="ui-fill" data-label="Board">
        <RouterLink
          className="ui-row-link ui-truncate"
          href={`/b/${board.slug}`}
        >
          {board.title}
        </RouterLink>
      </th>
      <td data-label="Artifacts">
        {board.artifactCount}{" "}
        {board.artifactCount === 1 ? "artifact" : "artifacts"}
      </td>
      <td data-label="Last active">{formatAge(board.lastActivityAt)}</td>
      <td className="ui-num" data-label="Size">
        {board.totalBytes > 0 ? formatBytes(board.totalBytes) : "–"}
      </td>
      <td data-label="Threads">
        {board.openThreadCount > 0
          ? `${String(board.openThreadCount)} open${
              board.unhandledCount > 0
                ? `, ${String(board.unhandledCount)} unanswered`
                : ""
            }`
          : "–"}
      </td>
      <td data-label="Expires">
        {expiry === null ? (
          <Chip severity="ok">Kept</Chip>
        ) : (
          <span data-testid="expiry">
            {expiry.amber ? (
              <Chip severity="warning">{expiry.text}</Chip>
            ) : (
              <Chip>{expiry.text}</Chip>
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

export function InboxPage(): React.JSX.Element {
  useLiveUpdates();
  const inbox = useInbox();
  const archive = useArchive();
  const router = useRouter();
  const rawSearch: unknown = useSearch({ strict: false });
  const parsedSearch = z
    .object({ tab: z.string().optional() })
    .safeParse(rawSearch);
  const requested = parsedSearch.success ? parsedSearch.data.tab : undefined;
  const tab = TABS.find((candidate) => candidate === requested) ?? "review";
  const [confirm, setConfirm] = useState<InboxBoard | null>(null);

  const boards = inbox.data?.boards ?? [];
  const sorted = [...boards].sort(
    (a, b) => Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt),
  );
  const shown = sorted.filter((board) => inTab(board, tab));
  const count = (candidate: InboxTab): number =>
    sorted.filter((board) => inTab(board, candidate)).length;

  return (
    <main id="content" tabIndex={-1}>
      <title>Inbox · Artifacts</title>
      <HeaderBar
        title="Inbox"
        tabs={
          <Tabs
            label="Show"
            value={tab}
            onChange={(next) => {
              void router.navigate({
                href: next === "review" ? "/" : `/?tab=${next}`,
                replace: true,
              });
            }}
            options={[
              {
                value: "review",
                label: "Needs review",
                count: count("review"),
              },
              { value: "active", label: "Active", count: count("active") },
              { value: "kept", label: "Kept", count: count("kept") },
              {
                value: "archived",
                label: "Archived",
                count: count("archived"),
              },
            ]}
          />
        }
      />
      {inbox.isPending ? (
        <State kind="loading">Loading…</State>
      ) : inbox.isError ? (
        <State kind="error">
          Could not load the inbox: {inbox.error.message}
        </State>
      ) : shown.length === 0 ? (
        <State kind="empty">{EMPTY[tab]}</State>
      ) : (
        <div className="ui-table-scroll">
          <table className="ui-table" data-stack aria-label="Boards">
            <thead>
              <tr>
                <th scope="col">Board</th>
                <th scope="col">Artifacts</th>
                <th scope="col">Last active</th>
                <th scope="col" className="ui-num">
                  Size
                </th>
                <th scope="col">Threads</th>
                <th scope="col">Expires</th>
                <th scope="col">
                  <span className="ui-sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((board) => (
                <Row key={board.id} board={board} onArchive={setConfirm} />
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Dialog
        open={confirm !== null}
        onOpenChange={(next) => {
          if (!next) setConfirm(null);
        }}
        title={`Archive “${confirm?.title ?? ""}”?`}
        actions={
          <>
            <DialogClose render={<Button>Cancel</Button>} />
            <Button
              variant="primary"
              onClick={() => {
                if (confirm !== null)
                  archive.mutate({ slug: confirm.slug, archived: true });
                setConfirm(null);
              }}
            >
              Archive board
            </Button>
          </>
        }
      >
        <p>
          Its files are deleted 7 days after you archive it. Threads stay. You
          can restore it until then.
        </p>
      </Dialog>
    </main>
  );
}
