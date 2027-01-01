import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { createTRPCClient, routerType } from "@trpc/client";
import { observable } from "@trpc/server/observable";
import { createRoot } from "react-dom/client";
import { page, userEvent } from "vitest/browser";
import { afterEach, expect, test, vi } from "vitest";
import "@shepherdjerred/console-ui/styles/index.css";
import "./inbox.css";
import {
  THEMES,
  VIEWPORTS,
  expectNoAxeViolations,
  expectNoHorizontalOverflow,
  setTheme,
  setViewport,
} from "@shepherdjerred/console-ui/testing/browser.ts";
import { createConsoleQueryClient } from "@shepherdjerred/console-client";
import type { AppRouter } from "@shepherdjerred/support/router";
import {
  ApproveSchema,
  CaseRefSchema,
  CreateSchema,
  DraftFromCodeSchema,
  LinkSchema,
  type CaseDetail,
  type Principal,
} from "@shepherdjerred/ops-model/support/contract.ts";
import { createAppRouter } from "./routes.tsx";
import type { TrackerTerminal } from "@shepherdjerred/ops-model/support/tracker-lifecycle.ts";
import { TRPCProvider } from "./trpc.ts";

const publicCase: CaseDetail = {
  id: "SUP-23",
  revision: 7,
  product: "scout",
  environment: "prod",
  channel: "github-issue",
  title: "Ranked and ARAM filters",
  requester: "Demo requester",
  state: "needs-reply",
  priority: "normal",
  kind: "question",
  owner: "agent/demo",
  trackerId: "AI-301",
  suggestedTrackerId: null,
  dueAt: null,
  hasDraft: true,
  deliveryProblem: false,
  updatedAt: "2026-12-28T12:00:00.000Z",
  destination: { label: "Public GitHub issue #752", public: true },
  draft: {
    body: "Open Subscriptions and edit the filters.",
    author: "agent/demo",
    topic: "Split ranked and ARAM",
    evidence: [
      { path: "guide.md", revision: "demo", summary: "Operator evidence." },
    ],
    stale: false,
  },
  messages: [
    {
      id: "msg-1",
      kind: "inbound",
      body: "Can I route ranked games and ARAM to different channels?",
      author: "Demo requester",
      createdAt: "2026-12-28T11:30:00.000Z",
      delivery: null,
    },
    {
      id: "msg-2",
      kind: "note",
      body: "Private operator-only note.",
      author: "Demo operator",
      createdAt: "2026-12-28T12:00:00.000Z",
      delivery: null,
    },
  ],
  context: { category: "Notifications" },
};

const linkedCase = {
  ...publicCase,
  id: "SUP-51",
  title: "Separate Scout support request",
  messages: [],
  draft: null,
  hasDraft: false,
} satisfies CaseDetail;

function trackerQueueFixture(input: unknown) {
  if (typeof input !== "object" || input === null || !("cursor" in input)) {
    throw new Error("Invalid review queue input");
  }
  if (input.cursor === undefined)
    return { items: [], unavailable: 1, nextCursor: linkedCase.id };
  return {
    items: [
      {
        id: linkedCase.id,
        product: linkedCase.product,
        channel: linkedCase.channel,
        environment: linkedCase.environment,
        state: linkedCase.state,
        trackerId: "AI-301",
        terminal: { kind: "canceled", closedAt: linkedCase.updatedAt },
      },
    ],
    unavailable: 0,
    nextCursor: null,
  };
}

function trackerFollowupsFixture(record: CaseDetail) {
  return {
    items: [record, linkedCase].map((item) => {
      const reply = item.messages.findLast(({ kind }) => kind === "reply");
      return {
        id: item.id,
        product: item.product,
        environment: item.environment,
        channel: item.channel,
        state: item.state,
        dueAt: item.dueAt,
        deliveryProblem: item.deliveryProblem,
        lastReply:
          reply === undefined
            ? null
            : { createdAt: reply.createdAt, delivery: reply.delivery },
      };
    }),
    nextCursor: null,
  };
}

let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  vi.restoreAllMocks();
});

test("only fetches a flagged screenshot after the operator chooses to reveal it", async () => {
  const attachment = "6a787680-dc29-46fe-a31c-434ff9e9a1db";
  const url = `/api/support-content/SUP-23/scout-image%3A${attachment}`;
  const requests: string[] = [];
  const originalFetch = globalThis.fetch;
  const canvas = new OffscreenCanvas(320, 120);
  const drawing = canvas.getContext("2d");
  if (drawing === null)
    throw new Error("Browser fixture cannot draw screenshots");
  drawing.fillStyle = "#172640";
  drawing.fillRect(0, 0, 320, 120);
  drawing.fillStyle = "#ffffff";
  drawing.font = "16px sans-serif";
  drawing.fillText("Scout screenshot fixture", 20, 40);
  drawing.fillStyle = "#76deb2";
  drawing.fillRect(20, 62, 150, 16);
  const screenshot = await canvas.convertToBlob();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    if (input !== url) return originalFetch(input, init);
    requests.push(init?.method ?? "GET");
    return new Response(screenshot, {
      headers: { "Content-Type": "image/png" },
    });
  });
  await mount("/?case=SUP-23", {
    ...publicCase,
    messages: publicCase.messages.map((message) =>
      message.kind === "inbound"
        ? {
            ...message,
            body: "",
            attachments: [
              { id: attachment, moderation: "flagged" },
              { id: crypto.randomUUID(), moderation: "archive-unavailable" },
            ],
          }
        : message,
    ),
  });
  const reveal = page.getByRole("button", { name: "Click to view" });
  await expect.element(reveal).toBeVisible();
  await expect.element(page.getByText("Image unavailable")).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Retry check" }))
    .not.toBeInTheDocument();
  expect(requests).toEqual([]);
  await reveal.click();
  await expect
    .element(page.getByRole("img", { name: "Support screenshot" }))
    .toBeVisible();
  expect(requests).toEqual(["POST"]);
  await page.getByRole("button", { name: "Hide content" }).click();
  await expect
    .element(page.getByRole("img", { name: "Support screenshot" }))
    .not.toBeInTheDocument();
});

async function mount(
  route = "/?case=SUP-23",
  initial = publicCase,
  terminal: TrackerTerminal | "missing" | null = null,
) {
  let record = initial;
  let principal: Principal = { id: "test-operator", role: "operator" };
  const approvals: unknown[] = [];
  const created: unknown[] = [];
  const codeDrafts: unknown[] = [];
  const trackerSearches: unknown[] = [];
  const trackerCreates: unknown[] = [];
  const client = createTRPCClient({
    router: routerType<AppRouter>(),
    links: [
      () =>
        ({ op }) =>
          observable((observer) => {
            const data = (() => {
              switch (op.path) {
                case "whoami":
                  return principal;
                case "counts":
                  return {
                    needsReply: 1,
                    draftsToReview: 1,
                    overdue: 0,
                    deliveryProblems: 0,
                    updatedAt: record.updatedAt,
                  };
                case "list":
                  return { items: [record], nextCursor: null };
                case "get":
                  return CaseRefSchema.parse(op.input).id === linkedCase.id
                    ? linkedCase
                    : record;
                case "trackerIssueLifecycle":
                  return {
                    trackerId: record.trackerId,
                    lifecycle:
                      terminal === "missing"
                        ? null
                        : (terminal ?? { kind: "other" }),
                  };
                case "trackerFollowupQueue":
                  return trackerQueueFixture(op.input);
                case "trackerSearch":
                  trackerSearches.push(op.input);
                  return {
                    items: [
                      { id: "AI-425", title: "Improve subscription filters" },
                    ],
                  };
                case "trackerCreate":
                  trackerCreates.push(op.input);
                  record = {
                    ...record,
                    trackerId: "AI-426",
                    revision: record.revision + 1,
                  };
                  return { id: record.id, revision: record.revision };
                case "link":
                  record = {
                    ...record,
                    trackerId: LinkSchema.parse(op.input).trackerId,
                    revision: record.revision + 1,
                  };
                  return { id: record.id, revision: record.revision };
                case "trackerFollowups":
                  return trackerFollowupsFixture(record);
                case "codeDraftsAvailable":
                  return true;
                case "draftFromCode": {
                  codeDrafts.push(DraftFromCodeSchema.parse(op.input));
                  record = {
                    ...record,
                    revision: record.revision + 1,
                    hasDraft: true,
                    draft: {
                      ...publicCase.draft,
                      author: "test-operator",
                      topic: "Product question",
                      body: "Open account settings to manage match notifications.",
                      evidence: [
                        { path: "notifications.ts", revision: "fixture" },
                      ],
                      stale: false,
                    },
                  };
                  return { id: record.id, revision: record.revision };
                }
                case "create": {
                  const input = CreateSchema.parse(op.input);
                  created.push(input);
                  record = {
                    ...record,
                    id: "SUP-24",
                    revision: 1,
                    product: input.product,
                    title: input.title,
                    requester: input.requester,
                    context: input.context,
                    channel: "manual",
                    destination: null,
                    draft: null,
                    hasDraft: false,
                  };
                  return { id: record.id, revision: record.revision };
                }
                case "approve": {
                  const input = ApproveSchema.parse(op.input);
                  approvals.push(input);
                  record = {
                    ...record,
                    revision: record.revision + 1,
                    hasDraft: false,
                    draft: null,
                    state: "waiting-on-customer",
                  };
                  return { id: record.id, revision: record.revision };
                }
                default:
                  throw new Error(`Unexpected procedure ${op.path}`);
              }
            })();
            observer.next({ result: { data } });
            observer.complete();
          }),
    ],
  });
  const cache = createConsoleQueryClient();
  const router = createAppRouter(
    createMemoryHistory({ initialEntries: [route] }),
  );
  await router.load();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  cleanup = () => {
    root.unmount();
    container.remove();
    cache.clear();
  };
  root.render(
    <QueryClientProvider client={cache}>
      <TRPCProvider trpcClient={client} queryClient={cache}>
        <RouterProvider router={router} />
      </TRPCProvider>
    </QueryClientProvider>,
  );
  return {
    approvals,
    created,
    codeDrafts,
    trackerSearches,
    trackerCreates,
    cache,
    simulateIdentity: async (identity: Principal) => {
      principal = identity;
      await cache.invalidateQueries({ queryKey: ["support-identity"] });
    },
    simulateDraft: async (draft: NonNullable<CaseDetail["draft"]>) => {
      record = {
        ...record,
        revision: record.revision + 1,
        draft,
        hasDraft: true,
      };
      await cache.invalidateQueries({
        queryKey: ["support", "test-operator", "detail"],
      });
    },
    simulateInbound: async (message?: CaseDetail["messages"][number]) => {
      record = {
        ...record,
        revision: record.revision + 1,
        messages:
          message === undefined
            ? record.messages
            : [...record.messages, message],
      };
      await cache.invalidateQueries({
        queryKey: ["support", "test-operator", "detail"],
      });
    },
  };
}

test("searches Tracker from a case and links the chosen existing issue", async () => {
  await setViewport(VIEWPORTS.desktop);
  const { trackerCreates, trackerSearches } = await mount(undefined, {
    ...publicCase,
    trackerId: null,
  });
  await page.getByRole("button", { name: "Link Tracker issue" }).click();
  const dialog = page.getByRole("dialog", { name: "Link Tracker issue" });
  await dialog
    .getByRole("searchbox", { name: "Search Tracker" })
    .fill("subscription filters");
  await dialog.getByRole("button", { name: "Search", exact: true }).click();
  await expect
    .element(dialog.getByText("Improve subscription filters"))
    .toBeVisible();
  expect(trackerSearches).toEqual([{ query: "subscription filters" }]);
  await dialog.getByRole("button", { name: "Link AI-425" }).click();
  await expect
    .element(page.getByRole("link", { name: "AI-425" }))
    .toBeVisible();
  expect(trackerCreates).toEqual([]);
});

test("previews a separate engineering summary before creating and linking Tracker work", async () => {
  await setViewport(VIEWPORTS.mobile);
  const { trackerCreates } = await mount(undefined, {
    ...publicCase,
    trackerId: null,
  });
  await page.getByRole("button", { name: "Link Tracker issue" }).click();
  await page.getByRole("button", { name: "Create Tracker issue" }).click();
  const dialog = page.getByRole("dialog", { name: "Create Tracker issue" });
  const title = dialog.getByRole("textbox", { name: "Issue title" });
  const summary = dialog.getByRole("textbox", { name: "Engineering summary" });
  await expect.element(title).toHaveValue("");
  await expect.element(summary).toHaveValue("");
  await title.fill("Preserve subscription filters");
  await summary.fill(
    "Keep selected filters when the settings dialog is reopened.",
  );
  await dialog.getByRole("button", { name: "Preview issue" }).click();
  await expect
    .element(dialog.getByRole("heading", { name: "Preview the Tracker issue" }))
    .toHaveFocus();
  await expect
    .element(dialog.getByText("Preserve subscription filters"))
    .toBeVisible();
  expect(trackerCreates).toEqual([]);
  expectNoHorizontalOverflow();
  await expectNoAxeViolations();
  await dialog.getByRole("button", { name: "Create and link issue" }).click();
  await expect
    .element(page.getByRole("link", { name: "AI-426" }))
    .toBeVisible();
  expect(trackerCreates).toEqual([
    {
      id: "SUP-23",
      expectedRevision: 7,
      requestId: expect.any(String),
      title: "Preserve subscription filters",
      summary: "Keep selected filters when the settings dialog is reopened.",
    },
  ]);
});

test("reviews Tracker-linked cases on mobile and opens only the chosen reply", async () => {
  await setViewport(VIEWPORTS.mobile);
  const { approvals } = await mount();
  const trigger = page.getByRole("button", { name: "Review linked cases" });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Follow-ups for AI-301" });
  await expect
    .element(dialog.getByRole("link", { name: "Review SUP-23" }))
    .toBeVisible();
  await expect
    .element(dialog.getByRole("link", { name: "Review SUP-51" }))
    .toBeVisible();
  await expect
    .element(dialog.getByText("Private operator-only note."))
    .not.toBeInTheDocument();
  expectNoHorizontalOverflow();
  await expectNoAxeViolations();

  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(trigger).toHaveFocus();
  await trigger.click();
  await dialog.getByRole("link", { name: "Review SUP-51" }).click();
  await expect
    .element(page.getByRole("heading", { name: linkedCase.title }))
    .toBeVisible();
  expect(approvals).toEqual([]);
});

test("cues only the linked case still waiting after Tracker completion", async () => {
  await setViewport(VIEWPORTS.desktop);
  const completed = {
    kind: "completed",
    closedAt: "2026-12-28T12:00:00.000Z",
  } as const;
  const { approvals } = await mount(
    "/?case=SUP-23",
    {
      ...publicCase,
      messages: [
        ...publicCase.messages,
        {
          id: "reply-after-completion",
          kind: "reply",
          body: "Synthetic reply for one case.",
          author: "Demo operator",
          createdAt: "2026-12-28T12:00:01.000Z",
          delivery: "delivered",
        },
      ],
    },
    completed,
  );
  await page.getByRole("button", { name: "Review linked cases" }).click();
  const dialog = page.getByRole("dialog", { name: "Follow-ups for AI-301" });
  await expect
    .element(dialog.getByText("Tracker completed", { exact: false }))
    .toBeVisible();
  await expect.element(dialog.getByText("Needs follow-up")).toBeVisible();
  expect(dialog.getByText("Needs follow-up").elements()).toHaveLength(1);
  expect(approvals).toEqual([]);
  await expectNoAxeViolations();
});

test("keeps linked cases visible when Tracker has no lifecycle record", async () => {
  await setViewport(VIEWPORTS.mobile);
  await mount("/?case=SUP-23", publicCase, "missing");
  await page.getByRole("button", { name: "Review linked cases" }).click();
  const dialog = page.getByRole("dialog", { name: "Follow-ups for AI-301" });
  await expect
    .element(dialog.getByText("Tracker status is unavailable."))
    .toBeVisible();
  await expect
    .element(dialog.getByRole("link", { name: "Review SUP-51" }))
    .toBeVisible();
});

test("reviews Tracker follow-ups across pages without approving a reply", async () => {
  await setViewport(VIEWPORTS.mobile);
  const { approvals } = await mount();
  await page.getByRole("button", { name: "Open navigation" }).click();
  await page.getByRole("link", { name: "Tracker follow-ups" }).click();
  await expect
    .element(page.getByRole("heading", { name: "Tracker follow-ups" }))
    .toBeVisible();
  await expect
    .element(
      page.getByText(
        "Tracker status could not be checked for 1 linked case on this page.",
      ),
    )
    .toBeVisible();
  await page.getByRole("button", { name: "Check more cases" }).click();
  await expect
    .element(page.getByText("AI-301 canceled", { exact: false }))
    .toBeVisible();
  await expectNoHorizontalOverflow();
  await expectNoAxeViolations();
  await page.getByRole("link", { name: "Review SUP-51" }).click();
  await expect
    .element(page.getByRole("heading", { name: linkedCase.title }))
    .toBeVisible();
  expect(approvals).toEqual([]);
});

test("generates a draft from a separate product question and opens it for editing", async () => {
  await setViewport(VIEWPORTS.desktop);
  const { approvals, codeDrafts } = await mount("/?case=SUP-23", {
    ...publicCase,
    draft: null,
    hasDraft: false,
  });
  await page.getByRole("button", { name: "Draft from code" }).click();
  const dialog = page.getByRole("dialog", { name: "Draft from code" });
  const question = "Can Scout disable automatic match notifications?";
  await dialog
    .getByRole("textbox", { name: "Product question" })
    .fill(question);
  await expectNoAxeViolations();
  await dialog.getByRole("button", { name: "Generate draft" }).click();

  await expect
    .element(page.getByRole("textbox", { name: "Reply text" }))
    .toHaveValue("Open account settings to manage match notifications.");
  expect(codeDrafts).toEqual([
    {
      id: "SUP-23",
      expectedRevision: 7,
      question,
      requestId: expect.any(String),
    },
  ]);
  expect(approvals).toEqual([]);
});

test("retires operator case data when authorization changes", async () => {
  await setViewport(VIEWPORTS.desktop);
  const { cache, simulateIdentity } = await mount();
  await expect
    .element(page.getByText("Private operator-only note."))
    .toBeVisible();
  expect(
    cache.getQueriesData({ queryKey: ["support", "test-operator"] }).length,
  ).toBeGreaterThan(0);

  await simulateIdentity({
    id: "test-operator",
    role: "agent",
    products: ["scout"],
  });

  await expect
    .element(page.getByText("The inbox requires an operator account."))
    .toBeVisible();
  await expect
    .element(page.getByText("Private operator-only note."))
    .not.toBeInTheDocument();
  expect(
    cache.getQueriesData({ queryKey: ["support", "test-operator"] }),
  ).toEqual([]);
});

test("keeps the most recent conversation message in view", async () => {
  await setViewport(VIEWPORTS.desktop);
  const message = {
    id: "new",
    kind: "inbound",
    body: "Follow-up about the reported issue.",
    author: "Demo requester",
    createdAt: publicCase.updatedAt,
    delivery: null,
  } satisfies CaseDetail["messages"][number];
  const { simulateInbound } = await mount("/?case=SUP-23", {
    ...publicCase,
    messages: Array.from({ length: 24 }, (_, index) => ({
      ...message,
      id: String(index),
    })),
  });
  const thread = page.getByRole("region", { name: "Case conversation" });
  await expect.element(thread).toBeVisible();
  const element = thread.element();
  expect(element.scrollTop).toBeGreaterThan(0);
  element.scrollTop = 0;

  await simulateInbound(message);

  await expect.poll(() => element.scrollTop).toBeGreaterThan(0);
});

test.each(THEMES)(
  "renders a real case layout without axe violations in %s mode",
  async (theme) => {
    setTheme(theme);
    await setViewport(VIEWPORTS.desktop);
    await mount();
    await expect
      .element(page.getByRole("heading", { name: publicCase.title ?? "" }))
      .toBeVisible();
    expectNoHorizontalOverflow();
    await expectNoAxeViolations();
  },
);

test("reviews exact public destination and text on mobile, with no private note", async () => {
  setTheme("light");
  await setViewport(VIEWPORTS.mobile);
  const { approvals, simulateDraft } = await mount();
  await page.getByLabelText("Reply text").fill("Select Edit filters.");
  await page.getByRole("button", { name: "Review public comment" }).click();
  const review = page.getByRole("dialog", { name: "Review public comment" });
  await expect
    .element(review.getByText("Public GitHub issue #752", { exact: true }))
    .toBeVisible();
  await expect
    .element(review.getByText("Select Edit filters.", { exact: true }))
    .toBeVisible();
  await expect
    .element(review.getByText("Private operator-only note."))
    .not.toBeInTheDocument();
  expectNoHorizontalOverflow();
  await expectNoAxeViolations();
  await review.getByRole("button", { name: "Approve public comment" }).click();
  await expect
    .element(page.getByText("Reply approved and queued for delivery."))
    .toBeVisible();
  expect(approvals).toEqual([
    {
      id: "SUP-23",
      requestId: expect.any(String),
      expectedRevision: 7,
      body: "Select Edit filters.",
    },
  ]);
  await expect.element(page.getByLabelText("Reply text")).toHaveValue("");
  const draft = publicCase.draft;
  if (draft === null) throw new Error("Expected a fixture draft");
  await simulateDraft({ ...draft, body: "New draft after approval." });
  await expect
    .element(page.getByLabelText("Reply text"))
    .toHaveValue("New draft after approval.");
});

test("requires a fresh review after the case revision changes", async () => {
  await setViewport(VIEWPORTS.desktop);
  const { approvals, simulateInbound } = await mount();
  await page.getByRole("button", { name: "Review public comment" }).click();
  await simulateInbound();
  const review = page.getByRole("dialog", { name: "Review public comment" });
  await expect
    .element(review.getByRole("button", { name: "Approve public comment" }))
    .toBeDisabled();
  expect(approvals).toEqual([]);
});

test("the Media wizard saves title and episode in the new case", async () => {
  setTheme("light");
  await setViewport(VIEWPORTS.mobile);
  const { created } = await mount("/?view=all&product=media");
  await page.getByRole("button", { name: "New case" }).click();
  const wizard = page.getByRole("dialog", { name: "New case" });
  await wizard.getByLabelText("Requester").fill("Demo member");
  await wizard.getByLabelText("Media title").fill("Arrival");
  await wizard.getByLabelText("Season and episode").fill("S1E2");
  await wizard.getByLabelText("Subject").fill("Media subtitle issue");
  await wizard.getByLabelText("Report").fill("Captions are delayed.");
  await wizard.getByRole("button", { name: "Create case" }).click();
  await expect
    .element(page.getByRole("heading", { name: "Media subtitle issue" }))
    .toBeVisible();
  await expect.element(page.getByText("S1E2", { exact: true })).toBeVisible();
  expect(created).toEqual([
    {
      product: "media",
      requester: "Demo member",
      title: "Media subtitle issue",
      body: "Captions are delayed.",
      kind: "question",
      context: { title: "Arrival", episode: "S1E2" },
      requestId: expect.any(String),
    },
  ]);
});
