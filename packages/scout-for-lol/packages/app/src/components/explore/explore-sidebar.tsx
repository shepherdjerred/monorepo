import { memo, useMemo, useState } from "react";
import { Link } from "react-router";
import {
  Link2,
  LoaderCircle,
  Mic,
  MoreHorizontal,
  Pencil,
  Search,
  Trash2,
} from "lucide-react";
import type { ExploreConversation } from "@scout-for-lol/data";
import { Chip } from "@scout-for-lol/design-system/components/surfaces/chip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@scout-for-lol/design-system/components/overlays/dropdown-menu";
import {
  EXPLORE_CHAT_LIST_LIMIT,
  filterChats,
  groupChats,
} from "#src/lib/explore/explore-chat-groups.ts";

/**
 * The chat list.
 *
 * Rendered beside a chat and inside a sheet, so it takes its state from the
 * page rather than owning any. Memoized so composer keystrokes and streamed
 * tokens don't re-render every row's dropdown; the page passes stable
 * callbacks to keep that effective.
 */
export const ExploreSidebar = memo(function ExploreSidebarView(props: {
  conversations: ExploreConversation[];
  activeId: string | null;
  onSelect: (conversationId: string) => void;
  onNew: () => void;
  onRename: (conversation: ExploreConversation) => void;
  onDelete: (conversation: ExploreConversation) => void;
  statusForConversation: (
    conversationId: string,
  ) => "running" | "completed" | "failed" | null;
  /** Set when the list itself could not be read. */
  onRetry?: (() => void) | undefined;
}) {
  const [search, setSearch] = useState("");

  const groups = useMemo(
    () => groupChats(filterChats(props.conversations, search)),
    [props.conversations, search],
  );

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <Chip
        variant="go"
        className="w-full shrink-0 justify-center"
        onClick={props.onNew}
      >
        New chat
      </Chip>

      {props.conversations.length > 4 && (
        <div className="relative shrink-0">
          <Search
            className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-scout-subtle"
            aria-hidden="true"
          />
          <input
            name="chatSearch"
            type="search"
            aria-label="Search chats"
            value={search}
            placeholder="Search chats"
            className="h-10 w-full rounded-[var(--scout-radius-pill)] border-0 bg-[var(--scout-surface-inset)] pr-3 pl-10 text-[0.9375rem] text-scout-ink shadow-[var(--scout-ring)] placeholder:text-scout-subtle"
            onChange={(event) => {
              setSearch(event.target.value);
            }}
          />
        </div>
      )}

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto pb-4">
        {groups.map((group) => (
          <section key={group.label} aria-label={group.label}>
            <h3 className="px-3.5 py-1.5 font-sans text-sm font-semibold text-scout-subtle">
              {group.label}
            </h3>
            <ul className="space-y-0.5">
              {group.conversations.map((conversation) => (
                <ConversationRow
                  key={conversation.id}
                  conversation={conversation}
                  active={conversation.id === props.activeId}
                  status={props.statusForConversation(conversation.id)}
                  onSelect={props.onSelect}
                  onRename={props.onRename}
                  onDelete={props.onDelete}
                />
              ))}
            </ul>
          </section>
        ))}

        <ListNote
          shown={groups.length}
          total={props.conversations.length}
          searching={search.trim().length > 0}
          onRetry={props.onRetry}
        />
      </div>
    </div>
  );
});

function ListNote(props: {
  shown: number;
  total: number;
  searching: boolean;
  onRetry: (() => void) | undefined;
}) {
  const className = "px-3.5 text-sm text-scout-subtle";
  if (props.onRetry !== undefined)
    return (
      <div className="space-y-2 px-3.5">
        <p className="text-sm text-scout-subtle" role="alert">
          Chats couldn&apos;t load
        </p>
        <Chip variant="ghost" onClick={props.onRetry}>
          Retry
        </Chip>
      </div>
    );
  if (props.shown === 0)
    return (
      <p className={className}>
        {props.searching ? "No match" : "No chats yet"}
      </p>
    );
  return props.total >= EXPLORE_CHAT_LIST_LIMIT ? (
    <p className={className}>Latest {EXPLORE_CHAT_LIST_LIMIT}</p>
  ) : null;
}

function ConversationRow(props: {
  conversation: ExploreConversation;
  active: boolean;
  status: "running" | "completed" | "failed" | null;
  onSelect: (conversationId: string) => void;
  onRename: (conversation: ExploreConversation) => void;
  onDelete: (conversation: ExploreConversation) => void;
}) {
  const { conversation } = props;
  return (
    <li
      className={`group relative flex items-center gap-1 rounded-[1.125rem] pr-3 text-scout-ink focus-within:pr-10 hover:pr-10 has-data-[state=open]:pr-10 pointer-coarse:pr-10 ${
        props.active
          ? "bg-[var(--scout-surface-inset-strong)] font-semibold"
          : "hover:bg-[var(--scout-surface-inset)]"
      }`}
    >
      <Link
        to={`/explore/${conversation.id}`}
        aria-current={props.active ? "page" : undefined}
        className="flex min-h-11 min-w-0 flex-1 items-center gap-1.5 rounded-[1.125rem] py-2 pl-3.5 text-left text-[0.9375rem] text-inherit no-underline focus-visible:ring-2 focus-visible:ring-scout-focus"
        onClick={(event) => {
          if (
            event.defaultPrevented ||
            event.button !== 0 ||
            event.metaKey ||
            event.altKey ||
            event.ctrlKey ||
            event.shiftKey
          ) {
            return;
          }
          event.preventDefault();
          props.onSelect(conversation.id);
        }}
      >
        {conversation.origin === "voice" && (
          <Mic
            className="size-3.5 shrink-0 text-scout-subtle"
            aria-label="Voice conversation"
          />
        )}
        <span className="min-w-0 flex-1 truncate">{conversation.title}</span>
        {conversation.shareToken !== null && (
          <Link2
            className="size-3.5 shrink-0 text-scout-subtle"
            aria-label="Shared"
          />
        )}
      </Link>
      <ConversationRunStatus status={props.status} />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="absolute right-1.5 flex size-8 items-center justify-center rounded-full text-scout-subtle opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 hover:text-scout-ink focus-visible:ring-2 focus-visible:ring-scout-focus data-[state=open]:opacity-100 pointer-coarse:opacity-100"
            aria-label={`Actions for ${conversation.title}`}
          >
            <MoreHorizontal className="size-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-36">
          <DropdownMenuItem
            className="gap-2 text-sm"
            onSelect={() => {
              props.onRename(conversation);
            }}
          >
            <Pencil className="size-3.5 text-scout-subtle" />
            <span>Rename</span>
          </DropdownMenuItem>
          <DropdownMenuItem
            className="gap-2 text-sm text-scout-danger focus:bg-scout-danger-fill/10 focus:text-scout-danger"
            onSelect={() => {
              props.onDelete(conversation);
            }}
          >
            <Trash2 className="size-3.5 text-scout-danger" />
            <span>Delete</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}

function ConversationRunStatus(props: {
  status: "running" | "completed" | "failed" | null;
}) {
  if (props.status === null) return null;
  if (props.status === "running") {
    return (
      <span
        className="shrink-0 text-scout-subtle"
        role="status"
        aria-label="Answer running"
      >
        <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
      </span>
    );
  }
  return (
    <span
      className={`size-2 shrink-0 rounded-full ${
        props.status === "completed"
          ? "bg-scout-success-fill"
          : "bg-scout-danger-fill"
      }`}
      role="status"
      aria-label={
        props.status === "completed"
          ? "New answer available"
          : "Answer needs attention"
      }
    />
  );
}
