import { useMemo, useState, type ReactNode } from "react";
import { Loaded } from "@shepherdjerred/loaded";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import {
  Redirect,
  useGo,
  usePageSearch,
  useSearchText,
  useSearchWrite,
} from "#client/routes/navigation.tsx";
import { forumSearch, type ForumSearch } from "#client/routes/search.ts";
import { Inbox, Plus } from "lucide-react";
import { z } from "zod";
import {
  Banner,
  Button,
  Field,
  FilterBar,
  Section,
  State,
} from "@shepherdjerred/console-ui";
import { api, type BootstrapData } from "#client/data/api.ts";
import { useCurrentActor } from "#client/data/identity.ts";
import { useShell } from "#client/shell/shell-context.ts";
import {
  errorMessage,
  expiryDelay,
  type ForumScopeItem,
  type Post,
} from "./data.ts";
import { ActiveNoticesStrip } from "./forum-notices-strip.tsx";
import {
  hasActiveForumFilters,
  noProjectFilterValue,
  clearedForumSearch,
  forumChanges,
  readForumFilters,
  toForumListInput,
  type ForumFilters,
} from "./forum-params.ts";
import { ForumThreadRow, useForumListKeyboard } from "./forum-row.tsx";
import { PostDialog, type PostFormPrefill } from "./post-form.tsx";

const postNoun = { one: "post", other: "posts" };

/** A labelled native select drawn as one of the toolbar's inline fields. */
function FilterSelect({
  label,
  value,
  onChange,
  children,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <Field label={label} layout="inline">
      {(control) => (
        <select
          {...control}
          value={value}
          onChange={(event) => {
            onChange(event.target.value);
          }}
        >
          {children}
        </select>
      )}
    </Field>
  );
}

function ForumFilters({
  filters,
  inboxCount,
  projects,
  scopes,
  onChange,
}: {
  filters: ForumFilters;
  inboxCount: number;
  projects: BootstrapData["projects"];
  scopes: readonly ForumScopeItem[];
  onChange: (changes: Record<string, string | null | undefined>) => void;
}) {
  const activeProjects = projects.filter(
    ({ archivedAt }) => archivedAt === null,
  );
  return (
    <>
      <Button
        aria-pressed={filters.inbox}
        onClick={() => {
          onChange({ inbox: filters.inbox ? null : "1" });
        }}
      >
        <Inbox aria-hidden="true" />
        Inbox
        {inboxCount > 0 && <span className="ui-count">{inboxCount}</span>}
      </Button>
      <Button
        aria-pressed={filters.unread}
        onClick={() => {
          onChange({ unread: filters.unread ? null : "1" });
        }}
      >
        Unread
      </Button>
      <FilterSelect
        label="Type"
        value={filters.kind}
        onChange={(kind) => {
          onChange({ kind });
        }}
      >
        <option value="">All types</option>
        <option value="notice">Notices</option>
        <option value="discussion">Discussions</option>
        <option value="question">Questions</option>
        <option value="decision">Decisions</option>
      </FilterSelect>
      <FilterSelect
        label="Status"
        value={filters.state}
        onChange={(state) => {
          onChange({ state });
        }}
      >
        <option value="active">Active</option>
        <option value="open">Open</option>
        <option value="resolved">Resolved</option>
        <option value="expired">Expired</option>
        <option value="answered">Answered</option>
        <option value="unanswered">Unanswered</option>
        <option value="pinned">Pinned</option>
        <option value="all">All history</option>
      </FilterSelect>
      <FilterSelect
        label="Project"
        value={filters.project}
        onChange={(project) => {
          onChange({ project });
        }}
      >
        <option value="">All projects</option>
        <option value={noProjectFilterValue}>No project</option>
        {activeProjects.map((project) => (
          <option key={project.id} value={project.slug}>
            {project.name}
          </option>
        ))}
      </FilterSelect>
      <Field label="Scope" layout="inline">
        {(control) => (
          <>
            <input
              {...control}
              list="forum-filter-scopes-datalist"
              value={filters.scope}
              placeholder="Any scope"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              onChange={(event) => {
                onChange({ scope: event.target.value });
              }}
            />
            <datalist id="forum-filter-scopes-datalist">
              {scopes.map((item) => (
                <option key={item.scope} value={item.scope} />
              ))}
            </datalist>
          </>
        )}
      </Field>
      <FilterSelect
        label="Sort"
        value={filters.sort}
        onChange={(sort) => {
          onChange({ sort });
        }}
      >
        <option value="">Default</option>
        <option value="activity">Recent activity</option>
        <option value="newest">Newest</option>
        <option value="votes">Most votes</option>
        <option value="replies">Most replies</option>
      </FilterSelect>
    </>
  );
}

function ForumFeedResults({
  isPending,
  items,
  activeNotices,
  threadItems,
  writable,
  focused,
  setFocused,
  hasNextPage,
  isFetchingNextPage,
  fetchNextPage,
}: {
  isPending: boolean;
  items: readonly Post[];
  activeNotices: readonly Post[];
  threadItems: readonly Post[];
  writable: boolean;
  focused: string | undefined;
  setFocused: (identifier: string) => void;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  fetchNextPage: () => void;
}) {
  if (isPending) {
    return <State kind="loading">Loading posts…</State>;
  }
  if (items.length === 0) {
    return (
      <State kind="empty">
        No posts match these filters. Try broadening your search or switching
        status to All history.
      </State>
    );
  }
  return (
    <>
      <ActiveNoticesStrip
        notices={activeNotices}
        writable={writable}
        focused={focused}
        onFocusRow={setFocused}
      />
      {threadItems.length > 0 && (
        <Section
          title="Threads"
          count={threadItems.length}
          {...(hasNextPage
            ? {
                footer: (
                  <Button disabled={isFetchingNextPage} onClick={fetchNextPage}>
                    {isFetchingNextPage ? "Loading…" : "Load more posts"}
                  </Button>
                ),
              }
            : {})}
        >
          <ul className="forum-list" role="list" aria-label="Threads">
            {threadItems.map((post) => (
              <ForumThreadRow
                key={post.id}
                post={post}
                focused={focused === post.identifier}
                onFocusRow={setFocused}
              />
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}

function readComposerPrefill(search: ForumSearch): PostFormPrefill {
  const issueIdentifier = search.issue?.trim();
  const projectSlug = search.project?.trim();
  return {
    ...(search.kind === undefined ? {} : { kind: search.kind }),
    ...(issueIdentifier === undefined || issueIdentifier === ""
      ? {}
      : { issueIdentifier }),
    ...(projectSlug === undefined || projectSlug === "" ? {} : { projectSlug }),
  };
}

export function Forum() {
  const { bootstrap } = useShell();
  const actor = useCurrentActor();
  const navigate = useGo();
  const search = usePageSearch(forumSearch);
  const write = useSearchWrite();
  const [creating, setCreating] = useState(false);
  const [focused, setFocused] = useState<string>();

  const legacyPost = search.post?.trim() ?? "";
  const composeParam = search.compose === "1";
  const composerOpen = bootstrap.writesEnabled && (creating || composeParam);
  const prefill = readComposerPrefill(search);
  const filters = readForumFilters(search);
  const searchText = useSearchText(filters.query, (q) => {
    write(forumChanges({ q }), { replace: true });
  });
  const input = toForumListInput(filters, actor.key);
  const queryActive = bootstrap.forumEnabled && legacyPost === "";

  const posts = useInfiniteQuery({
    queryKey: ["forum", "list", input],
    queryFn: ({ pageParam }) =>
      api.forum.list.query({ ...input, cursor: pageParam }),
    initialPageParam: z.string().optional().parse(undefined),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: (observed) =>
      expiryDelay(
        observed.state.data?.pages.flatMap((page) => page.items) ?? [],
        observed.state.data?.pages.at(-1)?.checkedAt,
        observed.state.dataUpdatedAt,
      ),
    enabled: queryActive,
  });

  const inbox = useQuery({
    queryKey: ["forum", "inbox-count", actor.key],
    queryFn: () =>
      api.forum.inbox.query({
        viewerActorKey: actor.key,
        unreadOnly: true,
        limit: 1,
      }),
    enabled: queryActive,
  });

  const scopes = useQuery({
    queryKey: ["forum", "scopes"],
    queryFn: () => api.forum.scopes.query(),
    enabled: queryActive,
  });

  const postsState = Loaded.fromQuery(posts);
  const feed = Loaded.getOrElse(postsState, undefined);
  const items = useMemo(
    () => feed?.pages.flatMap((page) => page.items) ?? [],
    [feed],
  );
  const showNoticesStrip =
    filters.query.trim() === "" &&
    (filters.state === "active" || filters.state === "open");
  const activeNotices = useMemo(
    () =>
      showNoticesStrip
        ? items.filter(
            (post) =>
              post.kind === "notice" && post.state === "open" && !post.expired,
          )
        : [],
    [items, showNoticesStrip],
  );
  const threadItems = useMemo(() => {
    const stripIds = new Set(activeNotices.map((notice) => notice.id));
    return items.filter((post) => !stripIds.has(post.id));
  }, [items, activeNotices]);

  const orderedIdentifiers = useMemo(
    () => [
      ...activeNotices.map((post) => post.identifier),
      ...threadItems.map((post) => post.identifier),
    ],
    [activeNotices, threadItems],
  );

  const keyboardRef = useForumListKeyboard({
    identifiers: orderedIdentifiers,
    focused,
    setFocused,
    navigate,
    writable: bootstrap.writesEnabled,
    openComposer: () => {
      setCreating(true);
    },
  });

  if (legacyPost !== "") {
    return <Redirect to={`/forum/${encodeURIComponent(legacyPost)}`} />;
  }

  if (!bootstrap.forumEnabled) {
    return <State kind="empty">The forum is currently disabled.</State>;
  }

  function closeComposer() {
    setCreating(false);
    if (composeParam) {
      write(
        { compose: undefined, issue: undefined, kind: undefined },
        { replace: true },
      );
    }
  }

  const total = feed?.pages[0]?.total ?? 0;
  return (
    <div className="forum-page" ref={keyboardRef}>
      <search aria-label="Filter forum posts">
        <FilterBar
          search={{
            id: "forum-search",
            label: "Search posts",
            placeholder: "Search titles, replies, or FM-12…",
            value: searchText.text,
            onChange: searchText.change,
          }}
          filters={
            <ForumFilters
              filters={filters}
              inboxCount={inbox.data?.total ?? 0}
              projects={bootstrap.projects}
              scopes={scopes.data ?? []}
              onChange={(changes) => {
                write(forumChanges(changes), { replace: true });
              }}
            />
          }
          {...(feed === undefined
            ? {}
            : {
                count: {
                  shown: items.length,
                  total,
                  noun: postNoun,
                },
              })}
          active={hasActiveForumFilters(filters)}
          onClear={() => {
            searchText.reset();
            write(clearedForumSearch(), { replace: true });
          }}
          end={
            <Button
              variant="primary"
              aria-keyshortcuts="N"
              disabled={!bootstrap.writesEnabled}
              onClick={() => {
                setCreating(true);
              }}
            >
              <Plus aria-hidden="true" />
              New post
            </Button>
          }
        />
      </search>
      {postsState.status === "degraded" && (
        <Banner severity="warning" role="status">
          Showing the last available posts. The refresh failed.
        </Banner>
      )}
      {postsState.status === "error" ? (
        <State
          kind="error"
          action={
            <Button
              onClick={() => {
                void posts.refetch();
              }}
            >
              Retry
            </Button>
          }
        >
          {errorMessage(postsState.errors[0].error)}
        </State>
      ) : (
        <ForumFeedResults
          isPending={postsState.status === "loading"}
          items={items}
          activeNotices={activeNotices}
          threadItems={threadItems}
          writable={bootstrap.writesEnabled}
          focused={focused}
          setFocused={setFocused}
          hasNextPage={posts.hasNextPage}
          isFetchingNextPage={posts.isFetchingNextPage}
          fetchNextPage={() => {
            void posts.fetchNextPage();
          }}
        />
      )}
      <PostDialog
        title="New post"
        open={composerOpen}
        prefill={prefill}
        close={closeComposer}
        created={(createdPost) => {
          navigate(`/forum/${createdPost.identifier}`);
        }}
      />
    </div>
  );
}
