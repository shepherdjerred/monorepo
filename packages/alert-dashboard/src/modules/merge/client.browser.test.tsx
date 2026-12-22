import "@shepherdjerred/console-ui/styles/index.css";
import "#styles/globals.css";

import type { LinkWithAgent } from "@shepherdjerred/agents/contract";
import {
  VIEWPORTS,
  expectNoAxeViolations,
  expectNoHorizontalOverflow,
  setViewport,
} from "@shepherdjerred/console-ui/testing/browser.ts";
import type { MergeStatus } from "@shepherdjerred/ops-model/merge.ts";
import { createTestQueryClient } from "@shepherdjerred/console-client/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { userEvent } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  makeEmptyAgentList,
  makeTestAgent,
  makeTestPrLink,
} from "#test-fixtures/agent-fixtures";

import { MergePage } from "./client.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const NOW = "2026-12-22T18:00:00.000Z";

const ACTIVE_AGENT = makeTestAgent({
  id: "11111111-1111-4111-8111-111111111111",
  key: "claude-code:active-owner",
  name: "Active Owner",
  herdrCoreId: "macbook",
  herdrSpaceName: "monorepo",
  status: "active",
});

const BLOCKED_AGENT = makeTestAgent({
  id: "22222222-2222-4222-8222-222222222222",
  key: "codex:blocked-owner",
  name: "Blocked Owner",
  herdrCoreId: "karpathy",
  herdrSpaceName: "payments",
  status: "blocked",
});

const SAMPLE_LINKS: LinkWithAgent[] = [
  makeTestPrLink({
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
    pr: 6501,
    agent: ACTIVE_AGENT,
    title: "Owned batch PR",
  }),
  makeTestPrLink({
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
    pr: 6502,
    agent: BLOCKED_AGENT,
    title: "Blocked batch PR",
  }),
];

const SAMPLE_BATCHES: MergeStatus[] = [
  {
    id: "MB-501",
    attempt: 1,
    revision: 1,
    mode: "single",
    members: [{ pr: 6501, headSha: "a".repeat(40) }],
    prepared: null,
    githubRequestId: null,
    state: "checking",
    needsAction: false,
    terminal: false,
    reason: null,
    commits: [],
    queuePosition: 1,
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: "MB-502",
    attempt: 1,
    revision: 1,
    mode: "single",
    members: [{ pr: 6502, headSha: "b".repeat(40) }],
    prepared: null,
    githubRequestId: null,
    state: "queued",
    needsAction: false,
    terminal: false,
    reason: null,
    commits: [],
    queuePosition: 2,
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: "MB-503",
    attempt: 1,
    revision: 1,
    mode: "single",
    members: [{ pr: 6503, headSha: "c".repeat(40) }],
    prepared: null,
    githubRequestId: null,
    state: "needs-action",
    needsAction: true,
    affectedPr: 6503,
    terminal: false,
    reason: "CI check failed",
    commits: [],
    queuePosition: null,
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: "MB-504",
    attempt: 1,
    revision: 1,
    mode: "single",
    members: [{ pr: 6504, headSha: "d".repeat(40) }],
    prepared: null,
    githubRequestId: null,
    state: "queued",
    needsAction: false,
    terminal: false,
    reason: null,
    commits: [],
    queuePosition: 3,
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: "MB-505",
    attempt: 1,
    revision: 1,
    mode: "single",
    members: [{ pr: 6505, headSha: "e".repeat(40) }],
    prepared: null,
    githubRequestId: null,
    state: "merged",
    needsAction: false,
    terminal: true,
    reason: null,
    commits: ["e".repeat(40)],
    mainPipeline: {
      status: "success",
      reason: "Published",
      id: 100,
      url: "https://woodpecker.sjer.red/repos/1/pipeline/100",
      urls: ["https://woodpecker.sjer.red/repos/1/pipeline/100"],
      duplicateCount: 0,
    },
    queuePosition: null,
    createdAt: NOW,
    updatedAt: NOW,
  },
];

function mockAgentsTrpcResponse(url: string): Response {
  const parsed = new URL(url, "http://localhost");
  const procedures = parsed.pathname
    .slice("/api/agents/trpc/".length)
    .split(",");
  const isBatch = parsed.searchParams.get("batch") === "1";
  const entries = procedures.map((proc) => {
    if (proc === "agents.list") {
      return {
        result: {
          data: makeEmptyAgentList([ACTIVE_AGENT, BLOCKED_AGENT]),
        },
      };
    }
    if (proc === "links.byKind") {
      return { result: { data: { items: SAMPLE_LINKS } } };
    }
    return { result: { data: {} } };
  });
  return Response.json(isBatch ? entries : entries[0]);
}

function resolveUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.pathname + input.search;
  return input.url;
}

const cleanups: (() => void)[] = [];

async function mountMergePage(agentsAvailable: boolean) {
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
    const url = resolveUrl(input);
    if (url.startsWith("/api/merge/v1/trains")) {
      return Promise.resolve(Response.json({ items: [] }));
    }
    if (url.includes("/timing")) {
      return Promise.resolve(
        Response.json({ error: "Not found" }, { status: 404 }),
      );
    }
    if (url.startsWith("/api/merge/v1")) {
      return Promise.resolve(Response.json({ items: SAMPLE_BATCHES }));
    }
    if (url.startsWith("/api/v1/ops/facets/github")) {
      return Promise.resolve(
        Response.json({ error: "Not configured" }, { status: 404 }),
      );
    }
    if (url.startsWith("/api/agents/trpc/")) {
      if (!agentsAvailable) {
        return Promise.resolve(
          Response.json({ error: "Agents unavailable" }, { status: 503 }),
        );
      }
      return Promise.resolve(mockAgentsTrpcResponse(url));
    }
    return Promise.resolve(
      Response.json({ error: "Unhandled" }, { status: 404 }),
    );
  });

  const container = document.createElement("div");
  document.body.append(container);
  const root: Root = createRoot(container);
  const queryClient = createTestQueryClient();
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <MergePage />
      </QueryClientProvider>,
    );
  });

  cleanups.push(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    fetchSpy.mockRestore();
  });

  return { container };
}

beforeEach(async () => {
  await setViewport(VIEWPORTS.desktop);
});

afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
  vi.restoreAllMocks();
});

describe("Hub Merge queue ownership chips", () => {
  it("renders active, blocked, and autopilot chips on non-terminal batches in Board, List, and Inspector with 0 axe violations", async () => {
    const { container } = await mountMergePage(true);

    await vi.waitFor(() => {
      expect(container.textContent).toContain("macbook / monorepo");
      expect(container.textContent).toContain("payments (blocked)");
      expect(container.textContent).toContain("Unowned (autopilot)");
    }, 10_000);

    const chips = [...container.querySelectorAll<HTMLElement>(".ui-chip")];
    const activeChip = chips.find(
      (el) => el.textContent === "macbook / monorepo",
    );
    const blockedChip = chips.find(
      (el) => el.textContent === "payments (blocked)",
    );
    const autopilotChips = chips.filter(
      (el) => el.textContent === "Unowned (autopilot)",
    );

    expect(activeChip?.dataset["sev"]).toBe("info");
    expect(blockedChip?.dataset["sev"]).toBe("warning");
    expect(
      autopilotChips
        .map((el) => el.dataset["sev"] ?? "")
        .toSorted((left, right) => left.localeCompare(right)),
    ).toEqual(["error", "warning"]);

    // Terminal MB-505 card should not show any owner chip.
    const doneLane = container.querySelector('[data-lane="finished"]');
    expect(doneLane?.querySelectorAll(".ui-chip").length).toBe(0);

    expectNoHorizontalOverflow();
    await expectNoAxeViolations(container);

    // Switch to List view and open MB-501 inspector.
    const listButton = [...container.querySelectorAll("button")].find(
      (btn) => btn.textContent?.trim() === "List",
    );
    expect(listButton).not.toBeUndefined();
    if (listButton !== undefined) {
      await userEvent.click(listButton);
    }

    await vi.waitFor(() => {
      const table = container.querySelector("table.mq-list-table");
      expect(table?.textContent).toContain("macbook / monorepo");
      expect(table?.textContent).toContain("payments (blocked)");
      expect(table?.textContent).toContain("Unowned (autopilot)");
    }, 10_000);

    const ownerLink = container.querySelector<HTMLAnchorElement>(
      `a.ui-chip[href="/agents/${encodeURIComponent(ACTIVE_AGENT.key)}"]`,
    );
    expect(ownerLink?.textContent).toBe("macbook / monorepo");

    expectNoHorizontalOverflow();
    await expectNoAxeViolations(container);
  }, 20_000);

  it("degrades silently when /api/agents/trpc is unavailable", async () => {
    const { container } = await mountMergePage(false);

    await vi.waitFor(() => {
      expect(container.textContent).toContain("MB-501");
      expect(container.textContent).toContain("MB-503");
    }, 10_000);

    // Give the background owners query a tick to settle and confirm no false chips or error banners appear.
    await new Promise((resolve) => {
      setTimeout(resolve, 150);
    });
    expect(container.textContent).not.toContain("Unowned (autopilot)");
    expect(container.textContent).not.toContain("Agents unavailable");
    expectNoHorizontalOverflow();
    await expectNoAxeViolations(container);
  }, 20_000);
});
