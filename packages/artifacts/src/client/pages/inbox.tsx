import {
  Banner,
  Button,
  Dialog,
  DialogClose,
  HeaderBar,
  SearchField,
  State,
  Tabs,
  useSearchShortcut,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useMemo, useRef, useState } from "react";
import {
  useRouteSearch,
  useSearchUpdate,
} from "@shepherdjerred/console-client";
import type { InboxBoard } from "#client/data/api.ts";
import { useArchive } from "#client/data/mutations.ts";
import { useInbox } from "#client/data/queries.ts";
import { useLiveUpdates } from "#client/data/live.ts";
import { inboxSearch, type InboxTab } from "#client/search.ts";
import {
  compareBoards,
  InboxBoardTable,
  inTab,
  matchesQuery,
  type SortDir,
  type SortKey,
} from "./inbox-table.tsx";

const EMPTY: Readonly<Record<InboxTab, string>> = {
  review: "Nothing needs your review.",
  active: "No boards yet. Agents publish with toolkit artifacts publish.",
  kept: "No kept boards. Keep a board to stop it expiring.",
  archived: "No archived boards.",
};

function InboxBody({
  tab,
  inCurrentTab,
  shown,
  query,
  searchRef,
  sortKey,
  sortDir,
  onQueryChange,
  onSort,
  onArchive,
}: {
  readonly tab: InboxTab;
  readonly inCurrentTab: readonly InboxBoard[];
  readonly shown: readonly InboxBoard[];
  readonly query: string;
  readonly searchRef: React.RefObject<HTMLInputElement | null>;
  readonly sortKey: SortKey;
  readonly sortDir: SortDir;
  readonly onQueryChange: (value: string) => void;
  readonly onSort: (key: SortKey) => void;
  readonly onArchive: (board: InboxBoard) => void;
}): React.JSX.Element {
  if (inCurrentTab.length === 0) {
    return <State kind="empty">{EMPTY[tab]}</State>;
  }
  const trimmed = query.trim();
  const countLabel =
    trimmed === ""
      ? `${String(shown.length)} ${shown.length === 1 ? "board" : "boards"}`
      : `${String(shown.length)} of ${String(inCurrentTab.length)}`;
  return (
    <>
      <div className="ar-inbox-tools">
        <div className="ar-inbox-search">
          <SearchField
            ref={searchRef}
            label="Filter boards"
            placeholder="Filter boards…"
            value={query}
            onChange={(event) => {
              onQueryChange(event.target.value);
            }}
          />
        </div>
        <span className="ar-inbox-count" role="status">
          {countLabel}
        </span>
      </div>
      {shown.length === 0 ? (
        <State
          kind="empty"
          action={
            <Button
              onClick={() => {
                onQueryChange("");
              }}
            >
              Clear filter
            </Button>
          }
        >
          No boards match “{trimmed}”.
        </State>
      ) : (
        <InboxBoardTable
          boards={shown}
          sortKey={sortKey}
          sortDir={sortDir}
          onSort={onSort}
          onArchive={onArchive}
        />
      )}
    </>
  );
}

export function InboxPage(): React.JSX.Element {
  useLiveUpdates();
  const inbox = useInbox();
  const loadedInbox = Loaded.fromQuery(inbox);
  const archive = useArchive();
  const tab = useRouteSearch(inboxSearch).tab ?? "review";
  const updateSearch = useSearchUpdate();
  const [confirm, setConfirm] = useState<InboxBoard | null>(null);
  const [query, setQuery] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("activity");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const searchRef = useRef<HTMLInputElement>(null);
  useSearchShortcut(searchRef);

  const boards = useMemo(() => inbox.data?.boards ?? [], [inbox.data?.boards]);
  const inCurrentTab = useMemo(
    () => boards.filter((board) => inTab(board, tab)),
    [boards, tab],
  );
  const shown = useMemo(
    () =>
      inCurrentTab
        .filter((board) => matchesQuery(board, query))
        .toSorted((a, b) => compareBoards(a, b, sortKey, sortDir)),
    [inCurrentTab, query, sortKey, sortDir],
  );
  const count = (candidate: InboxTab): number =>
    boards.filter((board) => inTab(board, candidate)).length;

  function toggleSort(next: SortKey): void {
    if (sortKey === next) {
      setSortDir((current) => (current === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(next);
      setSortDir(next === "title" ? "asc" : "desc");
    }
  }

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
              updateSearch(
                { tab: next === "review" ? undefined : next },
                { replace: true },
              );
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
      <LoadingBlock
        values={{ inbox: loadedInbox }}
        fallback={<State kind="loading">Loading…</State>}
        renderError={(errors) => (
          <State kind="error">
            Could not load the inbox: {Loaded.messageOf(errors[0].error)}
          </State>
        )}
      >
        {(_data, meta) => (
          <>
            {meta.errors.length > 0 ? (
              <Banner severity="warning" role="status">
                Showing cached boards. Refresh failed:{" "}
                {Loaded.messageOf(meta.errors[0]?.error)}
              </Banner>
            ) : null}
            <InboxBody
              tab={tab}
              inCurrentTab={inCurrentTab}
              shown={shown}
              query={query}
              searchRef={searchRef}
              sortKey={sortKey}
              sortDir={sortDir}
              onQueryChange={setQuery}
              onSort={toggleSort}
              onArchive={setConfirm}
            />
          </>
        )}
      </LoadingBlock>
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
