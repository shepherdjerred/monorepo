import "@shepherdjerred/console-ui/styles/index.css";
import "#client/styles/tokens.css";
import "#client/styles/base.css";
import "#client/dispatch/dispatch.css";

import { mountBrowserNode } from "@shepherdjerred/console-ui/testing/browser.ts";
import { QueryClientProvider } from "@tanstack/react-query";
import { userEvent } from "vitest/browser";
import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";
import {
  api,
  queryClient,
  TRPCProvider,
  type BootstrapData,
  type IssueDetailData,
} from "#client/data/api.ts";
import { bootstrapKey, issueKey } from "#client/data/cache.ts";
import {
  DispatchProviderChoiceSchema,
  type AgentAssignment,
  type DispatchStatus,
} from "@shepherdjerred/agent-identity/dispatch-contract";
import { IssueAgentSection } from "./issue-agent-section.tsx";

const NOW = "2026-12-22T20:00:00.000Z";

const MOCK_STATUS: DispatchStatus = {
  enabled: true,
  autoIntakeEnabled: false,
  providers: [
    {
      provider: "claude-code",
      remainingPct: 78,
      fiveHourUsedPct: 22,
      weeklyUsedPct: 30,
      resetsAt: null,
      exhausted: false,
    },
    {
      provider: "codex",
      remainingPct: 68,
      fiveHourUsedPct: 32,
      weeklyUsedPct: 40,
      resetsAt: null,
      exhausted: false,
    },
    {
      provider: "antigravity",
      remainingPct: 91,
      fiveHourUsedPct: 9,
      weeklyUsedPct: 12,
      resetsAt: null,
      exhausted: false,
    },
    {
      provider: "grok",
      remainingPct: 72,
      fiveHourUsedPct: 28,
      weeklyUsedPct: 20,
      resetsAt: null,
      exhausted: false,
    },
    {
      provider: "muse",
      remainingPct: 84,
      fiveHourUsedPct: 16,
      weeklyUsedPct: 10,
      resetsAt: null,
      exhausted: false,
    },
  ],
  workers: [
    {
      id: "karpathy",
      label: "Karpathy",
      platform: "linux",
      online: true,
      cpuUtilPct: 42,
      cpuCores: 16,
      memoryUsedPct: 50,
      freeMemoryMb: 16_000,
      onBattery: false,
      activeAgents: 1,
      activeMachineAgents: 1,
      projectedCpuPct: 48,
      activeLocks: [],
      saturated: false,
      lastDispatchedAt: null,
    },
    {
      id: "macbook",
      label: "MacBook",
      platform: "darwin",
      online: true,
      cpuUtilPct: 24,
      cpuCores: 12,
      memoryUsedPct: 40,
      freeMemoryMb: 12_000,
      onBattery: false,
      activeAgents: 0,
      activeMachineAgents: 0,
      projectedCpuPct: 24,
      activeLocks: [],
      saturated: false,
      lastDispatchedAt: null,
    },
    {
      id: "desktop",
      label: "Windows",
      platform: "win32",
      online: false,
      cpuUtilPct: null,
      cpuCores: 16,
      memoryUsedPct: null,
      freeMemoryMb: null,
      onBattery: false,
      activeAgents: 0,
      activeMachineAgents: 0,
      projectedCpuPct: null,
      activeLocks: [],
      saturated: false,
      lastDispatchedAt: null,
    },
  ],
  activeAssignments: [],
  recentAssignments: [],
};

const MOCK_TEAM = {
  id: "t1",
  key: "AI",
  name: "AI Engineering",
  issueCounter: 42,
};

const MOCK_STATE = {
  id: "s1",
  teamId: "t1",
  name: "Todo",
  type: "unstarted" as const,
  color: "#6b7280",
  position: 0,
};

const MOCK_CREATOR = {
  id: "a1",
  key: "human:jerred",
  kind: "human" as const,
  name: "Jerred",
  firstSeenAt: NOW,
  lastSeenAt: NOW,
  seenCount: 1,
  firstMetadata: null,
  metadata: null,
};

const MOCK_BOOTSTRAP: BootstrapData = {
  teams: [MOCK_TEAM],
  projects: [],
  states: [MOCK_STATE],
  labels: [],
  actors: [],
  views: [],
  forumEnabled: true,
  liveUpdatesEnabled: false,
};

const MOCK_ISSUE: IssueDetailData = {
  id: "issue-42",
  teamId: "t1",
  number: 42,
  identifier: "AI-42",
  title: "Ship native Tracker dispatch UI",
  description: "Implement Concept A v6",
  priority: 2,
  priorityManual: false,
  kind: "feature",
  urgency: null,
  impact: null,
  effort: "m",
  stateId: "s1",
  projectId: null,
  creatorId: "a1",
  assigneeId: null,
  parentId: null,
  dueDate: null,
  boardOrder: 1024,
  voteCount: 0,
  revision: 1,
  externalRef: null,
  sourceMetadata: null,
  startedAt: null,
  completedAt: null,
  canceledAt: null,
  archivedAt: null,
  createdAt: NOW,
  updatedAt: NOW,
  team: MOCK_TEAM,
  state: MOCK_STATE,
  project: null,
  creator: MOCK_CREATOR,
  assignee: null,
  labels: [],
  parent: null,
  childCount: 0,
  completedChildCount: 0,
  children: [],
  comments: [],
  relations: [],
  attachments: [],
  votes: [],
  forumThreads: [],
  viewerVoted: false,
};

function makeAssignment(overrides: Partial<AgentAssignment>): AgentAssignment {
  return {
    id: "asgn-1",
    issueIdentifier: "AI-42",
    issueTitle: "Ship native Tracker dispatch UI",
    status: "running",
    requestedProvider: "auto",
    provider: "codex",
    requestedWorker: null,
    workerMachine: "karpathy",
    runtimeKind: "herdr",
    sessionRef: "karpathy/t42",
    workspaceRef: "/ws/ai-42",
    branch: "ai-42-dispatch",
    prNumber: null,
    prUrl: null,
    resourceLocks: [],
    questionSummary: null,
    lastError: null,
    requestedBy: "Jerred",
    createdAt: NOW,
    updatedAt: NOW,
    dispatchedAt: NOW,
    completedAt: null,
    ...overrides,
  };
}

type TrpcCall = { procedure: string; input: unknown };

const JsonRecordSchema = z.record(z.string(), z.unknown());
const EnqueueBodySchema = z.object({
  provider: DispatchProviderChoiceSchema,
  worker: z.string().nullable(),
});
const CommentBodySchema = z.object({ body: z.string() });

function requestUrl(rawUrl: string | URL | Request): string {
  if (typeof rawUrl === "string") return rawUrl;
  if (rawUrl instanceof URL) return rawUrl.toString();
  return rawUrl.url;
}

function installTrpcMock(
  handler: (procedure: string, input: unknown) => unknown,
) {
  const calls: TrpcCall[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation((rawUrl, init) => {
    const url = new URL(requestUrl(rawUrl), globalThis.location.origin);
    const procedures = url.pathname.replace(/^\/trpc\//u, "").split(",");
    const isBatch = url.searchParams.get("batch") === "1";
    let inputs: Record<string, unknown> = {};
    if (init?.method === "POST" && typeof init.body === "string") {
      inputs = JsonRecordSchema.parse(JSON.parse(init.body));
    } else if (url.searchParams.has("input")) {
      inputs = JsonRecordSchema.parse(
        JSON.parse(url.searchParams.get("input") ?? "{}"),
      );
    }
    const results = procedures.map((procedure, index) => {
      const input = isBatch ? inputs[String(index)] : inputs;
      calls.push({ procedure, input });
      return { result: { data: handler(procedure, input) } };
    });
    return Promise.resolve(Response.json(isBatch ? results : results[0]));
  });
  return calls;
}

async function waitFor<T>(
  fn: () => T | null | undefined,
  label: string,
): Promise<T> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const value = fn();
    if (value !== null && value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

function mountSection() {
  queryClient.setQueryData(bootstrapKey, MOCK_BOOTSTRAP);
  queryClient.setQueryData(issueKey("AI-42"), MOCK_ISSUE);
  return mountBrowserNode(
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={api} queryClient={queryClient}>
        <IssueAgentSection issue={MOCK_ISSUE} />
      </TRPCProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  queryClient.clear();
  vi.restoreAllMocks();
});

test("IssueAgentSection renders quiet idle selects and enqueues chosen provider and worker", async () => {
  let current: AgentAssignment | null = null;
  const calls = installTrpcMock((procedure, input) => {
    if (procedure === "dispatch.status") return MOCK_STATUS;
    if (procedure === "dispatch.forIssue") {
      return { assignment: current, history: current ? [current] : [] };
    }
    if (procedure === "dispatch.enqueue") {
      const body = EnqueueBodySchema.parse(input);
      current = makeAssignment({
        status: "queued",
        requestedProvider: body.provider,
        provider: body.provider === "auto" ? "codex" : body.provider,
        requestedWorker: body.worker,
        workerMachine: body.worker ?? "karpathy",
      });
      return { assignment: current, created: true };
    }
    return {};
  });

  const unmount = await mountSection();
  try {
    const providerSelect = await waitFor(
      () =>
        document.querySelector<HTMLSelectElement>(
          'select[name="dispatch-provider"]',
        ),
      "provider select",
    );
    const workerSelect = document.querySelector<HTMLSelectElement>(
      'select[name="dispatch-worker"]',
    );
    expect(workerSelect).not.toBeNull();
    expect(providerSelect.querySelector("selectedcontent")).not.toBeNull();

    const text = document.body.textContent;
    expect(text).not.toContain("Auto pick");
    expect(text).not.toContain("Best for design");
    expect(text).not.toContain("Complex / design");

    const windowsOpt = workerSelect?.querySelector<HTMLOptionElement>(
      'option[value="desktop"]',
    );
    expect(windowsOpt?.disabled).toBe(true);
    expect(windowsOpt?.textContent).toContain("Offline");

    await userEvent.selectOptions(providerSelect, "claude-code");
    if (workerSelect !== null) {
      await userEvent.selectOptions(workerSelect, "karpathy");
    }
    const sendBtn = [...document.querySelectorAll("button")].find(
      (b) => b.textContent.trim() === "Send to Agent",
    );
    expect(sendBtn).toBeDefined();
    sendBtn?.click();

    await waitFor(
      () => document.querySelector('[data-dispatch-status="queued"]'),
      "queued card",
    );
    const enqueueCall = calls.find((c) => c.procedure === "dispatch.enqueue");
    expect(enqueueCall?.input).toMatchObject({
      identifier: "AI-42",
      provider: "claude-code",
      worker: "karpathy",
    });
  } finally {
    await unmount();
  }
});

test("IssueAgentSection running state supports Cancel and quiet Take over in Herdr", async () => {
  let current: AgentAssignment | null = makeAssignment({ status: "running" });
  const calls = installTrpcMock((procedure) => {
    if (procedure === "dispatch.status") return MOCK_STATUS;
    if (procedure === "dispatch.forIssue") {
      return { assignment: current, history: current ? [current] : [] };
    }
    if (procedure === "dispatch.takeOver") {
      return { ok: true, assignment: current, error: null };
    }
    if (procedure === "dispatch.cancel") {
      current = makeAssignment({ status: "cancelled" });
      return { cancelled: true, assignment: current };
    }
    return {};
  });

  const unmount = await mountSection();
  try {
    await waitFor(
      () => document.querySelector('[data-dispatch-status="running"]'),
      "running card",
    );
    expect(document.body.textContent).toContain("ai-42-dispatch");

    const takeOverBtn = document.querySelector<HTMLButtonElement>(
      ".dispatch-escape-link",
    );
    expect(takeOverBtn?.textContent.trim()).toBe("Take over in Herdr");
    takeOverBtn?.click();

    await waitFor(
      () => calls.find((c) => c.procedure === "dispatch.takeOver"),
      "takeOver call",
    );

    const cancelBtn = [...document.querySelectorAll("button")].find(
      (b) => b.textContent.trim() === "Cancel",
    );
    cancelBtn?.click();

    await waitFor(
      () => document.querySelector('[data-dispatch-status="idle"]'),
      "idle card after cancel",
    );
    expect(calls.some((c) => c.procedure === "dispatch.cancel")).toBe(true);
  } finally {
    await unmount();
  }
});

test("IssueAgentSection needs_human state posts inline reply via comments.create", async () => {
  let current: AgentAssignment = makeAssignment({
    status: "needs_human",
    questionSummary: "Should metrics include a machine label?",
  });
  const calls = installTrpcMock((procedure, input) => {
    if (procedure === "dispatch.status") return MOCK_STATUS;
    if (procedure === "dispatch.forIssue") {
      return { assignment: current, history: [current] };
    }
    if (procedure === "comments.create") {
      const body = CommentBodySchema.parse(input);
      current = makeAssignment({ status: "running", questionSummary: null });
      return {
        id: "comment-101",
        issueId: "issue-42",
        authorId: "actor-1",
        body: body.body,
        createdAt: NOW,
        editedAt: null,
      };
    }
    return {};
  });

  const unmount = await mountSection();
  try {
    await waitFor(
      () => document.querySelector('[data-dispatch-status="needs_human"]'),
      "needs_human card",
    );
    expect(document.querySelector(".dispatch-question")?.textContent).toBe(
      "Should metrics include a machine label?",
    );

    const textarea = document.querySelector<HTMLTextAreaElement>(
      ".dispatch-reply-input",
    );
    expect(textarea).not.toBeNull();
    if (textarea !== null) {
      await userEvent.fill(textarea, "Keep it low-cardinality only.");
    }

    const replyBtn = await waitFor(() => {
      const btn = [...document.querySelectorAll("button")].find(
        (b) => b.textContent.trim() === "Send reply",
      );
      return btn && !btn.disabled ? btn : null;
    }, "enabled Send reply button");
    replyBtn.click();

    await waitFor(
      () => document.querySelector('[data-dispatch-status="running"]'),
      "running state after reply",
    );
    const commentCall = calls.find((c) => c.procedure === "comments.create");
    expect(commentCall?.input).toMatchObject({
      identifier: "AI-42",
      body: "Keep it low-cardinality only.",
    });
  } finally {
    await unmount();
  }
});

test("IssueAgentSection pr_ready state renders PR link and Send again action", async () => {
  const prAssignment = makeAssignment({
    status: "pr_ready",
    prNumber: 421,
    prUrl: "https://github.com/shepherdjerred/monorepo/pull/421",
  });
  let current = prAssignment;
  const calls = installTrpcMock((procedure) => {
    if (procedure === "dispatch.status") return MOCK_STATUS;
    if (procedure === "dispatch.forIssue") {
      return { assignment: current, history: [current] };
    }
    if (procedure === "dispatch.enqueue") {
      current = makeAssignment({ status: "queued" });
      return {
        assignment: makeAssignment({ status: "queued" }),
        created: true,
      };
    }
    return {};
  });

  const unmount = await mountSection();
  try {
    await waitFor(
      () => document.querySelector('[data-dispatch-status="pr_ready"]'),
      "pr_ready card",
    );
    const link = document.querySelector<HTMLAnchorElement>(".dispatch-pr-link");
    expect(link?.getAttribute("href")).toBe(
      "https://github.com/shepherdjerred/monorepo/pull/421",
    );
    expect(link?.textContent).toContain("#421");

    const sendAgain = [...document.querySelectorAll("button")].find(
      (b) => b.textContent.trim() === "Send again",
    );
    sendAgain?.click();
    const statusRegion = document.querySelector('p[role="status"]');
    expect(statusRegion?.textContent).toBe("Agent status: PR ready");
    const reenqueue = await waitFor(
      () => calls.find((c) => c.procedure === "dispatch.enqueue"),
      "re-enqueue call",
    );
    expect(reenqueue.input).toMatchObject({ restartPrReady: true });
    // The same element must survive the card swap for the change to announce.
    await waitFor(
      () =>
        statusRegion?.textContent === "Agent status: Queued" ? true : null,
      "queued announcement",
    );
    expect(statusRegion?.isConnected).toBe(true);
  } finally {
    await unmount();
  }
});

test("IssueAgentSection shows and announces why the last finished run failed", async () => {
  installTrpcMock((procedure) => {
    if (procedure === "dispatch.status") return MOCK_STATUS;
    if (procedure === "dispatch.forIssue") {
      return {
        assignment: null,
        history: [
          makeAssignment({ status: "failed", lastError: "worker crashed" }),
        ],
      };
    }
    return {};
  });
  const unmount = await mountSection();
  try {
    const note = await waitFor(
      () => document.querySelector(".dispatch-note.is-error"),
      "failure note",
    );
    expect(note.textContent).toBe("worker crashed");
    expect(document.querySelector('p[role="status"]')?.textContent).toBe(
      "Agent status: Failed",
    );
  } finally {
    await unmount();
  }
});

test("IssueAgentSection shows quiet unavailable note when agents backend fails", async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    throw new Error("offline");
  });
  const unmount = await mountSection();
  try {
    // The loading note has the same class, so wait for the failure's own text.
    const note = await waitFor(
      () =>
        [...document.querySelectorAll(".dispatch-note")].find((element) =>
          element.textContent.includes("unavailable"),
        ),
      "unavailable note",
    );
    expect(note.textContent).toContain("unavailable");
  } finally {
    await unmount();
  }
});
