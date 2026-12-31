import { StrictMode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryRouter,
  Outlet,
  RouterProvider,
  useNavigate,
} from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";
import {
  ExploreTranscriptSchema,
  type ExploreActiveRun,
} from "@scout-for-lol/data";
import { createTRPCClient, httpBatchLink, routerType } from "@trpc/client";
import type { AppRouter } from "@scout-for-lol/backend/trpc/router/index.ts";
import { ExploreRunsContext } from "#src/components/explore/explore-runs-context.ts";
import { ExploreRunsProvider } from "#src/components/explore/explore-runs-provider.tsx";
import { EXPLORE_TRANSCRIPT_VERSION } from "#src/hooks/use-explore-conversation.ts";
import { useRoutePresentation } from "#src/hooks/use-route-presentation.ts";
import { openExploreWithDraft } from "#src/lib/explore/explore-draft-link.ts";
import { TRPCProvider } from "#src/lib/query/trpc.ts";
import {
  createStoryQueryClient,
  storyTrpcClient,
  type StorySeed,
} from "#src/lib/storybook/trpc-stub.ts";
import { Explore } from "./explore.tsx";

const WORDS = "Start a competition: most wards placed";
const CHAT_ID = "44444444-4444-4444-8444-444444444444";

const CHAT = ExploreTranscriptSchema.parse({
  conversation: {
    id: CHAT_ID,
    title: "Who climbed?",
    createdAt: "2099-01-01T00:00:00.000Z",
    updatedAt: "2099-01-01T00:00:00.000Z",
  },
  messages: [
    {
      id: "55555555-5555-4555-8555-555555555555",
      role: "user",
      content: "Who climbed?",
      createdAt: "2099-01-01T00:00:00.000Z",
    },
    {
      id: "66666666-6666-4666-8666-666666666666",
      role: "assistant",
      parentId: "55555555-5555-4555-8555-555555555555",
      content: "RiverQuartz.",
      createdAt: "2099-01-01T00:00:01.000Z",
    },
  ],
});

/** A server that fails whatever it is asked, as tRPC sends it. */
function failingClient(data: Record<string, unknown>, message: string) {
  return createTRPCClient({
    router: routerType<AppRouter>(),
    links: [
      httpBatchLink({
        url: "/trpc",
        fetch: async () =>
          Response.json([{ error: { message, code: -32_000, data } }]),
      }),
    ],
  });
}

/** The app around the page, with another page's way into Explore. */
function Shell() {
  useRoutePresentation();
  const navigate = useNavigate();
  return (
    <ExploreRunsProvider>
      <button
        type="button"
        onClick={() => {
          void openExploreWithDraft(navigate, WORDS);
        }}
      >
        Ask Scout
      </button>
      <main>
        <Outlet />
      </main>
    </ExploreRunsProvider>
  );
}

/** Explore as the app runs it, with nothing behind it but seeded answers. */
async function open(
  input: {
    readonly entry?: string | { pathname: string; state: unknown };
    readonly used?: number;
    /** Shares none with Scout, or Scout could not read them. */
    readonly servers?: "none" | "unread";
    /** What the server answers a question with, in place of a run. */
    readonly startTurn?: () => Promise<ExploreActiveRun | null>;
    readonly client?: typeof storyTrpcClient;
  } = {},
) {
  const seed: StorySeed = (trpc, client) => {
    client.setQueryData(trpc.explore.activeRuns.queryOptions().queryKey, []);
    client.setQueryData(trpc.explore.list.queryOptions().queryKey, []);
    // Untyped: the page parses what it reads.
    const chatKey: readonly unknown[] = trpc.explore.get.queryKey({
      conversationId: CHAT_ID,
      version: EXPLORE_TRANSCRIPT_VERSION,
    });
    client.setQueryData(chatKey, CHAT);
    client.setQueryData(trpc.explore.status.queryOptions().queryKey, {
      enabled: true,
      servers: "available",
      modelPickerEnabled: false,
      spending: {
        month: "2098-12",
        globalUsedMicros: 0,
        userUsedMicros: 0,
        globalRemainingMicros: 1,
        userRemainingMicros: 1,
        resetsAt: "2099-01-01T00:00:00.000Z",
      },
      quota: [
        {
          scope: "user",
          window: "day",
          used: input.used ?? 0,
          limit: 40,
          remaining: 40 - (input.used ?? 0),
          resetsAt: "2099-01-01T12:00:00.000Z",
        },
      ],
    });
    if (input.servers !== undefined) {
      client.setQueryData(
        trpc.explore.status.queryOptions().queryKey,
        input.servers === "none"
          ? { enabled: false, refusal: "no_shared_server", quota: [] }
          : { enabled: true, servers: "unavailable", quota: [] },
      );
    }
  };
  const queryClient = createStoryQueryClient([seed]);
  const { startTurn } = input;
  const explore =
    startTurn === undefined ? (
      <Explore />
    ) : (
      <ExploreRunsContext.Provider
        value={{
          discoverySettled: true,
          pendingTurn: () => null,
          error: () => null,
          clearError: vi.fn(),
          startTurn,
          stop: vi.fn(),
          status: () => null,
        }}
      >
        <Explore />
      </ExploreRunsContext.Provider>
    );
  const router = createMemoryRouter(
    [
      {
        element: <Shell />,
        children: [
          { path: "/start", element: <h1>New competition</h1> },
          { path: "/explore/:conversationId?", element: explore },
        ],
      },
    ],
    { initialEntries: [input.entry ?? "/start"] },
  );
  await render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <TRPCProvider
          trpcClient={input.client ?? storyTrpcClient}
          queryClient={queryClient}
        >
          <RouterProvider router={router} />
        </TRPCProvider>
      </QueryClientProvider>
    </StrictMode>,
  );
  return router;
}

const box = () => page.getByRole("textbox", { name: "Question" });
const send = () => page.getByRole("button", { name: "Send" });
const askScout = () => page.getByRole("button", { name: "Ask Scout" });

afterEach(async () => {
  await cleanup();
  vi.restoreAllMocks();
});

describe("Opening Explore from another page with words typed in", () => {
  test("types them into a new chat, focused and unsent", async () => {
    const router = await open();
    await userEvent.click(askScout());
    await expect.element(box()).toHaveValue(WORDS);
    await expect.element(box()).toHaveFocus();
    expect(router.state.location.pathname).toBe("/explore");
    await expect
      .element(page.getByRole("button", { name: "Send" }))
      .toBeEnabled();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toHaveTextContent("What do you want to know?");
  });

  test("types them once: Back and forward again bring nothing", async () => {
    const router = await open();
    await userEvent.click(askScout());
    await expect.element(box()).toHaveValue(WORDS);
    await expect.element(box()).toHaveFocus();

    await router.navigate(-1);
    await expect
      .element(page.getByRole("heading", { name: "New competition" }))
      .toBeVisible();
    await router.navigate(1);
    await expect.element(box()).toHaveValue("");
  });

  test("types them again when the page is reloaded", async () => {
    const router = await open();
    await userEvent.click(askScout());
    await expect.element(box()).toHaveFocus();
    expect(router.state.location.state).toMatchObject({ exploreDraft: WORDS });
    await cleanup();

    // The history entry as the browser hands it to the next page load.
    await open({
      entry: {
        pathname: "/explore",
        state: {
          exploreDraft: WORDS,
          exploreDraftTakenBy: "the last page load",
        },
      },
    });
    await expect.element(box()).toHaveValue(WORDS);
    await expect.element(box()).toHaveFocus();
  });

  test("puts them under a draft that is already there", async () => {
    await open({ entry: "/explore" });
    await userEvent.fill(box(), "Who should I duo with?");
    await userEvent.click(askScout());
    await expect
      .element(box())
      .toHaveValue(`Who should I duo with?\n\n${WORDS}`);
  });

  test.each([
    { draft: WORDS },
    { exploreDraft: 7 },
    { exploreDraft: " " },
    "x",
  ])("ignores other navigation state: %j", async (state) => {
    await open({ entry: { pathname: "/explore", state } });
    await expect.element(box()).toHaveValue("");
  });

  test("says there are no questions left, and until when", async () => {
    await open({ used: 40 });
    await userEvent.click(askScout());
    await expect.element(box()).toHaveValue(WORDS);
    await expect
      .element(page.getByText(/^No questions left · Resets Jan 1 at /u))
      .toBeVisible();
  });
});

describe("Explore without the reader's servers", () => {
  test("says why the page is closed", async () => {
    await open({ entry: "/explore", servers: "none" });
    await expect
      .element(page.getByText("You don't share a server with Scout yet."))
      .toBeVisible();
    expect(box().query()).toBeNull();
  });

  test("says when they could not be read, and still takes a question", async () => {
    await open({ entry: "/explore", servers: "unread" });
    await expect
      .element(page.getByText("Scout can't reach your servers right now."))
      .toBeVisible();
    await expect.element(box()).toBeVisible();
  });
});

describe("Asking the first question of a chat", () => {
  const RUN: ExploreActiveRun = {
    runId: "11111111-1111-4111-8111-111111111111",
    conversationId: "22222222-2222-4222-8222-222222222222",
    questionMessageId: "33333333-3333-4333-8333-333333333333",
    leafIdAtStart: null,
    versionCountAtStart: 0,
    startedAt: "2099-01-01T00:00:00.000Z",
  };

  test("opens the chat in place of the blank page", async () => {
    const router = await open({ startTurn: async () => RUN });
    await userEvent.click(askScout());
    await expect.element(box()).toHaveFocus();
    await userEvent.click(send());
    await vi.waitFor(() => {
      expect(router.state.location.pathname).toBe(
        `/explore/${RUN.conversationId}`,
      );
    });
    await router.navigate(-1);
    await vi.waitFor(() => {
      expect(router.state.location.pathname).toBe("/start");
    });
  });

  test("leaves a reader who has gone to another page there", async () => {
    const run = Promise.withResolvers<ExploreActiveRun>();
    const router = await open({ startTurn: async () => run.promise });
    await userEvent.click(askScout());
    await expect.element(box()).toHaveFocus();
    await userEvent.click(send());
    await router.navigate("/start");
    await expect
      .element(page.getByRole("heading", { name: "New competition" }))
      .toBeVisible();
    const visited: string[] = [];
    router.subscribe(({ location }) => {
      visited.push(location.pathname);
    });
    run.resolve(RUN);
    await userEvent.click(askScout());
    await expect.element(box()).toHaveFocus();
    expect(new Set(visited)).toEqual(new Set(["/explore"]));
  });

  test("gives the words back when the question is refused", async () => {
    await open({ startTurn: async () => null });
    await userEvent.click(askScout());
    await expect.element(box()).toHaveFocus();
    await userEvent.click(send());
    await expect.element(box()).toHaveValue(WORDS);
  });
});

describe("Sharing a chat that fails", () => {
  test.each([
    { refusal: null, code: "PRECONDITION_FAILED", retry: false },
    { refusal: null, code: "INTERNAL_SERVER_ERROR", retry: true },
    { refusal: "servers_unavailable", code: "FORBIDDEN", retry: true },
  ])("offers Retry only when it could help: %j", async (failure) => {
    await open({
      entry: `/explore/${CHAT_ID}`,
      client: failingClient(
        { code: failure.code, accessRefusal: failure.refusal },
        "This chat can't be shared.",
      ),
    });
    await userEvent.click(
      page.getByRole("button", { name: "Share", exact: true }),
    );
    await expect
      .element(page.getByText("This chat can't be shared.").first())
      .toBeVisible();
    expect(page.getByRole("button", { name: "Retry" }).elements()).toHaveLength(
      failure.retry ? 1 : 0,
    );

    const dismiss = page.getByRole("button", { name: "Dismiss" });
    if (failure.retry) {
      expect(dismiss.query()).toBeNull();
      return;
    }
    await userEvent.click(dismiss);
    expect(page.getByRole("alert").query()).toBeNull();
    await expect.element(box()).toHaveFocus();
  });
});
