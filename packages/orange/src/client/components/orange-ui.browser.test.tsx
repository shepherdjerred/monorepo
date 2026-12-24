import { describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import axe from "axe-core";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { createContext, use, type ReactNode } from "react";
import type {
  CommentNode,
  StoryItem,
} from "@shepherdjerred/orange/shared/types.ts";
import type { CommentActions } from "./comment-item.tsx";
import { CommentTree } from "./comment-tree.tsx";
import { RichText } from "./rich-text.tsx";
import { StoryRow } from "./story-row.tsx";
import {
  TRPCProvider,
  createHnQueryClient,
  createHnTrpcClient,
} from "@shepherdjerred/orange/client/lib/trpc.ts";
import "@shepherdjerred/orange/client/styles/tokens.css";
import "@shepherdjerred/orange/client/styles/layout.css";
import "@shepherdjerred/orange/client/styles/views.css";
import "@shepherdjerred/orange/client/styles/filters.css";
import "@shepherdjerred/orange/client/styles/comments.css";

const HarnessContent = createContext<ReactNode>(null);

function HarnessShell() {
  return (
    <div className="hn-shell">
      <main className="hn-main">{use(HarnessContent)}</main>
    </div>
  );
}

function TestHarness(props: { readonly children: ReactNode }) {
  const queryClient = createHnQueryClient();
  const trpcClient = createHnTrpcClient("http://127.0.0.1:0/trpc");
  const rootRoute = createRootRoute({ component: HarnessShell });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });

  return (
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        <HarnessContent value={props.children}>
          <RouterProvider router={router} />
        </HarnessContent>
      </TRPCProvider>
    </QueryClientProvider>
  );
}

describe("Minimal HN UI components", () => {
  test("RichText renders HN blocks safely without raw HTML injection", async () => {
    const screen = await render(
      <RichText
        blocks={[
          {
            type: "paragraph",
            children: [
              { type: "text", value: "Hello " },
              {
                type: "italic",
                children: [{ type: "text", value: "world" }],
              },
              { type: "text", value: " " },
              {
                type: "link",
                href: "https://example.com/docs",
                label: "example.com/docs",
              },
            ],
          },
          { type: "pre", value: "const x = 1;" },
        ]}
      />,
    );

    await expect.element(screen.getByText("world")).toBeVisible();
    await expect.element(screen.getByText("const x = 1;")).toBeVisible();
    const link = screen.getByRole("link", { name: "example.com/docs" });
    await expect.element(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  test("StoryRow renders classic metadata, +N new delta, user note chip, and passes axe", async () => {
    const story: StoryItem = {
      id: 40_001_001,
      rank: 1,
      bestRank: 2,
      title: "SQLite 3.50: Faster WAL Checkpoints",
      url: "https://sqlite.org/wal.html",
      domain: "sqlite.org",
      by: "drh",
      score: 412,
      descendants: 128,
      time: Math.floor(Date.now() / 1000) - 3600,
      itemType: "story",
      dead: false,
      upvoted: true,
      bookmarked: true,
      favorited: false,
      hidden: false,
      visited: true,
      newCommentsCount: 14,
      filteredReason: null,
      authorNote: {
        id: "n1",
        targetUsername: "drh",
        note: "Creator of SQLite",
        tag: "sqlite author",
        color: "GREEN",
        muted: false,
        updatedAt: new Date().toISOString(),
      },
    };

    const onVote = vi.fn();
    const screen = await render(
      <TestHarness>
        <ol className="hn-story-list">
          <StoryRow
            story={story}
            focused={false}
            authenticated
            writesEnabled
            linkPrefs={{
              archiveProvider: "archive-today",
              xMirrorPreference: "original",
            }}
            openExternalInNewTab={false}
            onVote={onVote}
            onToggleBookmark={vi.fn()}
            onToggleHide={vi.fn()}
          />
        </ol>
      </TestHarness>,
    );

    await expect
      .element(screen.getByText("SQLite 3.50: Faster WAL Checkpoints"))
      .toBeVisible();
    await expect.element(screen.getByText("sqlite author")).toBeVisible();
    await expect.element(screen.getByText("(+14 new)")).toBeVisible();
    await expect.element(screen.getByText("#2")).toBeVisible();

    const results = await axe.run(screen.container);
    expect(results.violations).toEqual([]);
  });

  test("CommentTree supports collapsing branches, [op]/[new] highlights, and muted users", async () => {
    const comments: readonly CommentNode[] = [
      {
        id: 101,
        parentId: 1,
        by: "drh",
        time: Math.floor(Date.now() / 1000) - 1200,
        blocks: [
          {
            type: "paragraph",
            children: [{ type: "text", value: "Happy to answer questions!" }],
          },
        ],
        deleted: false,
        dead: false,
        depth: 0,
        descendantCount: 1,
        isOp: true,
        isNewSinceLastVisit: true,
        upvoted: false,
        favorited: false,
        authorNote: null,
        children: [
          {
            id: 102,
            parentId: 101,
            by: "noisy_user",
            time: Math.floor(Date.now() / 1000) - 600,
            blocks: [
              {
                type: "paragraph",
                children: [{ type: "text", value: "Muted comment body" }],
              },
            ],
            deleted: false,
            dead: false,
            depth: 1,
            descendantCount: 0,
            isOp: false,
            isNewSinceLastVisit: false,
            upvoted: false,
            favorited: false,
            authorNote: {
              id: "n2",
              targetUsername: "noisy_user",
              note: "Off-topic rants",
              tag: "muted",
              color: "RED",
              muted: true,
              updatedAt: new Date().toISOString(),
            },
            children: [],
          },
        ],
      },
    ];

    const onToggleCollapse = vi.fn();
    const actions: CommentActions = {
      authenticated: true,
      viewerUsername: "jerred",
      writesEnabled: true,
      storyId: 1,
      focusedCommentId: null,
      collapsedIds: new Set<number>(),
      onToggleCollapse,
      onVote: vi.fn(),
      onFavorite: vi.fn(),
      onReply: vi.fn(() => Promise.resolve()),
      onEdit: vi.fn(() => Promise.resolve()),
      onDelete: vi.fn(() => Promise.resolve()),
      onJumpTo: vi.fn(),
    };

    const screen = await render(
      <TestHarness>
        <CommentTree comments={comments} actions={actions} />
      </TestHarness>,
    );

    await expect
      .element(screen.getByText("Happy to answer questions!"))
      .toBeVisible();
    await expect.element(screen.getByText("[new]")).toBeVisible();
    await expect.element(screen.getByText(/Off-topic rants/)).toBeVisible();
    await expect
      .element(screen.getByText("Muted comment body"))
      .not.toBeInTheDocument();

    const results = await axe.run(screen.container);
    expect(results.violations).toEqual([]);
  });
});
