import "@shepherdjerred/console-ui/styles/index.css";
import "#styles/globals.css";
import "./agents.css";

import type {
  AgentRecord,
  LinkWithAgent,
} from "@shepherdjerred/agents/contract";
import {
  THEMES,
  VIEWPORTS,
  expectNoAxeViolations,
  expectNoHorizontalOverflow,
  setTheme,
  setViewport,
} from "@shepherdjerred/console-ui/testing/browser.ts";
import type { GitHubOpenPr } from "@shepherdjerred/ops-model/facets.ts";
import type { MergeStatus } from "@shepherdjerred/ops-model/merge.ts";
import type { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { userEvent } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createHubMountHarness,
  installHubJsdomGlobals,
} from "#client/test-mount.tsx";
import { opsFacetResponseSchema } from "#shared/ops-schema";
import {
  makeEmptyAgentList,
  makeTestAgent,
  makeTestPrLink,
} from "#test-fixtures/agent-fixtures";

import {
  agentsLinksByKindQuery,
  agentsListQuery,
  agentsOrphansQuery,
  hubGithubFacetQuery,
  hubMergeBatchesQuery,
} from "./api.ts";
import { CopyCommandButton } from "./copy-command-button.tsx";

const GITHUB_FACET_SCHEMA = opsFacetResponseSchema("github");

installHubJsdomGlobals();

const NOW_ISO = "2026-12-22T18:00:00.000Z";

function makeOpenPr(
  overrides: Partial<GitHubOpenPr> &
    Pick<GitHubOpenPr, "number" | "title" | "branch">,
): GitHubOpenPr {
  return {
    url: `https://github.com/shepherdjerred/monorepo/pull/${String(overrides.number)}`,
    authorLogin: "shepherdjerred",
    authorKind: "human",
    draft: false,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    ageHours: 2,
    baseRefName: "main",
    checks: "PASSING",
    reviewDecision: null,
    exactHeadApproved: false,
    mergeable: "MERGEABLE",
    labels: [],
    isRenovate: false,
    ...overrides,
  };
}

const LIVE_AGENT = makeTestAgent({
  id: "11111111-1111-4111-8111-111111111111",
  key: "claude-code:live-owner",
  name: "Live Coordinator",
  herdrCoreId: "macbook",
  herdrSpaceName: "monorepo",
  hcAddress: "hc://macbook/t12",
  status: "active",
});

const BLOCKED_AGENT = makeTestAgent({
  id: "22222222-2222-4222-8222-222222222222",
  key: "codex:blocked-owner",
  name: "Blocked Worker",
  herdrCoreId: "karpathy",
  herdrSpaceName: "checkout",
  hcAddress: "hc://karpathy/t4",
  status: "blocked",
});

const SAMPLE_OPEN_PRS: GitHubOpenPr[] = [
  makeOpenPr({
    number: 6701,
    title: "Unowned orphan draft PR",
    branch: "feat/orphan-draft",
    draft: true,
    mergeable: "CONFLICTING",
    checks: "FAILING",
  }),
  makeOpenPr({
    number: 6702,
    title: "Queued autopilot PR",
    branch: "feat/queue-autopilot",
  }),
  makeOpenPr({
    number: 6703,
    title: "Blocked owner PR",
    branch: "feat/blocked-owner",
  }),
  makeOpenPr({
    number: 6704,
    title: "Active owned PR",
    branch: "feat/active-owned",
  }),
  makeOpenPr({
    number: 6705,
    title: "Release please chore",
    branch: "release-please--branches--main",
  }),
];

const SAMPLE_BATCHES: MergeStatus[] = [
  {
    id: "MB-403",
    trainId: "MT-9",
    attempt: 1,
    revision: 2,
    mode: "single",
    members: [{ pr: 6702, headSha: "a".repeat(40) }],
    prepared: null,
    githubRequestId: null,
    state: "needs-action",
    needsAction: true,
    affectedPr: 6702,
    terminal: false,
    reason: "CI failed on merge batch",
    commits: [],
    queuePosition: null,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
  },
];

const SAMPLE_LINKS: LinkWithAgent[] = [
  makeTestPrLink({
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
    pr: 6703,
    agent: BLOCKED_AGENT,
    title: "Blocked owner PR",
  }),
  makeTestPrLink({
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
    pr: 6704,
    agent: LIVE_AGENT,
    title: "Active owned PR",
  }),
];

function seedPrOwnershipFleet(
  queryClient: QueryClient,
  options?: {
    readonly githubUnavailable?: boolean;
    readonly agents?: readonly AgentRecord[];
    readonly links?: readonly LinkWithAgent[];
  },
): void {
  const agents = options?.agents ?? [LIVE_AGENT, BLOCKED_AGENT];
  const links = options?.links ?? SAMPLE_LINKS;
  queryClient.setQueryData(
    agentsListQuery({ activeOnly: true, limit: 100 }).queryKey,
    makeEmptyAgentList(agents),
  );
  queryClient.setQueryData(
    agentsListQuery({ limit: 200 }).queryKey,
    makeEmptyAgentList(agents),
  );
  queryClient.setQueryData(agentsOrphansQuery("worktree").queryKey, {
    kind: "worktree",
    items: [],
  });
  queryClient.setQueryData(hubGithubFacetQuery().queryKey, () =>
    options?.githubUnavailable === true
      ? null
      : GITHUB_FACET_SCHEMA.parse({
          key: "github",
          generatedAt: NOW_ISO,
          receivedAt: NOW_ISO,
          stale: false,
          data: {
            openPrs: SAMPLE_OPEN_PRS,
            merged7d: [],
            mergesByAuthor7d: {},
            rateLimits: { graphql: null, core: null },
          },
        }),
  );
  queryClient.setQueryData(hubMergeBatchesQuery().queryKey, () => ({
    items: SAMPLE_BATCHES,
  }));
  queryClient.setQueryData(agentsLinksByKindQuery("pr").queryKey, {
    items: [...links],
  });
}

const { mount: mountHub, cleanup } = createHubMountHarness();

beforeEach(async () => {
  await setViewport(VIEWPORTS.desktop);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete document.documentElement.dataset["theme"];
});

describe("Hub Agents PR ownership section", () => {
  it.each(THEMES)(
    "renders all 5 ownership states, status chips, native <details> disclosures, and passes axe in %s theme",
    async (theme) => {
      setTheme(theme);
      const { container } = await mountHub("/agents", (queryClient) => {
        seedPrOwnershipFleet(queryClient);
      });

      await vi.waitFor(() => {
        expect(container.textContent).toContain("Unowned orphan draft PR");
        expect(container.textContent).toContain("Queued autopilot PR");
        expect(container.textContent).toContain("Blocked owner PR");
      }, 10_000);

      // Summary FigureStrip covers all 5 classifications.
      const summary = container.querySelector(
        'dl[aria-label="Pull request ownership summary"]',
      );
      expect(summary?.textContent).toContain("Orphans");
      expect(summary?.textContent).toContain("Queue autopilot");
      expect(summary?.textContent).toContain("Owner blocked");
      expect(summary?.textContent).toContain("Active");
      expect(summary?.textContent).toContain("Exempt");

      // Status, CI, Mergeable, and Merge Queue batch chips.
      expect(container.textContent).toContain("Draft");
      expect(container.textContent).toContain("Conflicting");
      expect(container.textContent).toContain("CI failing");
      expect(container.textContent).toContain("MB-403 · MT-9");
      expect(container.textContent).toContain("needs action");

      // Owner metadata for blocked PR.
      expect(container.textContent).toContain("karpathy / checkout");
      const blockedLink = [...container.querySelectorAll("a")].find(
        (link) => link.textContent === BLOCKED_AGENT.key,
      );
      expect(blockedLink?.getAttribute("href")).toContain(
        `/agents/${encodeURIComponent(BLOCKED_AGENT.key)}`,
      );

      // Copyable handoff command targets live candidate hcAddress.
      expect(container.textContent).toContain(
        "toolkit pr handoff 6701 --to hc://macbook/t12",
      );

      // Active and Exempt groups sit inside native <details> collapsed by default.
      const disclosures = [
        ...container.querySelectorAll<HTMLDetailsElement>(
          "details.ui-disclosure",
        ),
      ];
      expect(disclosures.length).toBe(2);
      const activeDisclosure = disclosures.find((el) =>
        el.querySelector("summary")?.textContent?.includes("Active"),
      );
      const exemptDisclosure = disclosures.find((el) =>
        el.querySelector("summary")?.textContent?.includes("Exempt"),
      );
      expect(activeDisclosure?.open).toBe(false);
      expect(exemptDisclosure?.open).toBe(false);
      expect(activeDisclosure?.textContent).toContain("Active owned PR");
      expect(exemptDisclosure?.textContent).toContain("Release please chore");

      expectNoHorizontalOverflow();
      await expectNoAxeViolations(container);
    },
    20_000,
  );

  it("falls back to toolkit pr claim when no live candidate exists and degrades cleanly when GitHub facet is unavailable", async () => {
    const blockedLink = SAMPLE_LINKS[0];
    const { container: noLiveContainer } = await mountHub(
      "/agents",
      (queryClient) => {
        seedPrOwnershipFleet(queryClient, {
          agents: [BLOCKED_AGENT],
          links: blockedLink === undefined ? [] : [blockedLink],
        });
      },
    );
    await vi.waitFor(() => {
      expect(noLiveContainer.textContent).toContain("toolkit pr claim 6701");
    }, 10_000);

    const { container: noGithubContainer } = await mountHub(
      "/agents",
      (queryClient) => {
        seedPrOwnershipFleet(queryClient, { githubUnavailable: true });
      },
    );
    await vi.waitFor(() => {
      expect(noGithubContainer.textContent).toContain(
        "GitHub pull request data is not available on this Hub.",
      );
    }, 10_000);
    await expectNoAxeViolations(noGithubContainer);
  }, 20_000);
});

describe("CopyCommandButton accessibility contract", () => {
  const roots: { root: Root; el: HTMLElement }[] = [];

  afterEach(() => {
    for (const item of roots.splice(0)) {
      act(() => {
        item.root.unmount();
      });
      item.el.remove();
    }
    vi.useRealTimers();
  });

  async function renderCopyButton() {
    const el = document.createElement("div");
    document.body.append(el);
    const root = createRoot(el);
    await act(async () => {
      root.render(
        <CopyCommandButton
          command="toolkit pr handoff 6701 --to hc://macbook/t12"
          ariaLabel="Copy handoff command for PR #6701"
        />,
      );
    });
    roots.push({ root, el });
    return el;
  }

  it("places role=status outside button, toggles via opacity, deduplicates repeat announcements, resets after 2000ms, and handles failure", async () => {
    const writeText = vi
      .fn<(text: string) => Promise<void>>()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("Clipboard denied"));

    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const el = await renderCopyButton();
    const button = el.querySelector<HTMLButtonElement>("button[type='button']");
    const status = el.querySelector<HTMLElement>('[role="status"]');

    expect(button?.getAttribute("aria-label")).toBe(
      "Copy handoff command for PR #6701",
    );
    expect(status).not.toBeNull();
    expect(button?.contains(status)).toBe(false);

    // Hidden via opacity only, never display:none or visibility:hidden.
    const hiddenStyle = status === null ? null : getComputedStyle(status);
    expect(hiddenStyle?.display).not.toBe("none");
    expect(hiddenStyle?.visibility).not.toBe("hidden");
    expect(status?.dataset["visible"]).toBe("false");

    if (button !== null) {
      await userEvent.click(button);
    }
    expect(writeText).toHaveBeenCalledWith(
      "toolkit pr handoff 6701 --to hc://macbook/t12",
    );
    expect(button?.disabled).toBe(false);
    expect(status?.dataset["visible"]).toBe("true");
    expect(status?.textContent).toBe("Copied\u{00A0}");

    // Second click mutates live-region text without trailing NBSP to re-announce in VoiceOver.
    if (button !== null) {
      await userEvent.click(button);
    }
    expect(status?.textContent).toBe("Copied");

    // Third click rejects clipboard write and shows visible "Copy failed".
    if (button !== null) {
      await userEvent.click(button);
    }
    expect(status?.dataset["tone"]).toBe("error");
    expect(status?.textContent).toBe("Copy failed\u{00A0}");
    expect(button?.disabled).toBe(false);

    // Feedback clears after 2000ms.
    await vi.waitFor(
      () => {
        expect(status?.dataset["visible"]).toBe("false");
        expect(status?.textContent).toBe("");
      },
      { timeout: 3500 },
    );

    await expectNoAxeViolations(el);
  }, 15_000);
});
