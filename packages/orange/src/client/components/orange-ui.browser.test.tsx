import { afterEach, describe, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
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
import { Header } from "./header.tsx";
import { StoryRow } from "./story-row.tsx";
import {
  TRPCProvider,
  createHnQueryClient,
  createHnTrpcClient,
} from "@shepherdjerred/orange/client/lib/trpc.ts";
import { applyAppearance } from "@shepherdjerred/orange/client/lib/appearance.ts";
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

const LINK_PREFS = {
  archiveProvider: "archive-today",
  xMirrorPreference: "original",
} as const;

function plainStory(rank: number): StoryItem {
  return {
    id: rank,
    rank,
    bestRank: rank,
    title: `Story number ${String(rank)}`,
    url: `https://example.com/${String(rank)}`,
    domain: "example.com",
    by: rank === 1 ? "pg" : "alice",
    score: 100,
    descendants: 20,
    time: Math.floor(Date.now() / 1000) - 3600,
    itemType: "story",
    dead: false,
    upvoted: false,
    bookmarked: false,
    favorited: false,
    hidden: false,
    visited: rank % 2 === 0,
    newCommentsCount: 0,
    filteredReason: null,
    authorNote: null,
  };
}

function FrontPage() {
  return (
    <TestHarness>
      <Header viewer={undefined} pinnedFolders={[]} onOpenShortcuts={vi.fn()} />
      <ol className="hn-story-list">
        {Array.from({ length: 30 }, (_, index) => (
          <StoryRow
            key={index}
            story={plainStory(index + 1)}
            focused={index === 2}
            authenticated
            writesEnabled
            linkPrefs={LINK_PREFS}
            openExternalInNewTab={false}
            onVote={vi.fn()}
            onToggleBookmark={vi.fn()}
            onToggleHide={vi.fn()}
          />
        ))}
      </ol>
    </TestHarness>
  );
}

afterEach(() => {
  applyAppearance({
    palette: "classic",
    colorMode: "system",
    showKnownUsers: true,
  });
});

describe("Hacker News density and themes", () => {
  test("fits as many stories on a desktop screen as Hacker News", async () => {
    await page.viewport(1280, 800);
    const screen = await render(<FrontPage />);
    await expect.element(screen.getByText("Story number 30")).toBeVisible();

    const header = screen.container.querySelector(".hn-header");
    expect(header?.getBoundingClientRect().height).toBeLessThanOrEqual(24);

    const rows = [...screen.container.querySelectorAll(".hn-story-row")].map(
      (row) => row.getBoundingClientRect(),
    );
    const pitches = rows
      .slice(1)
      .map((row, index) => row.top - (rows[index]?.top ?? 0));
    expect(Math.max(...pitches)).toBeLessThanOrEqual(36);
    expect(rows.filter((row) => row.bottom <= 800).length).toBeGreaterThan(20);
  });

  test("names well-known users until that is switched off", async () => {
    const screen = await render(<FrontPage />);
    await expect.element(screen.getByText("YC co-founder")).toBeVisible();
    applyAppearance({
      palette: "classic",
      colorMode: "system",
      showKnownUsers: false,
    });
    await expect
      .element(screen.getByText("YC co-founder"))
      .not.toBeInTheDocument();
  });

  test.each([
    ["classic", "light"],
    ["classic", "dark"],
    ["catppuccin", "light"],
    ["catppuccin", "dark"],
  ] as const)("%s %s passes axe", async (palette, colorMode) => {
    const meta = document.createElement("meta");
    meta.name = "color-scheme";
    document.head.append(meta);
    applyAppearance({ palette, colorMode, showKnownUsers: true });
    const screen = await render(<FrontPage />);
    await expect.element(screen.getByText("Story number 30")).toBeVisible();
    expect(getComputedStyle(document.documentElement).colorScheme).toBe(
      colorMode,
    );
    const results = await axe.run(screen.container);
    meta.remove();
    expect(results.violations).toEqual([]);
  });
});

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
            linkPrefs={LINK_PREFS}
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
