import { createShortcutRegistry } from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded/index.ts";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { renderWithRouter } from "@shepherdjerred/console-client/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import {
  BROWSER_ACTOR,
  findingsQuery,
  projectsQuery,
  viewerQuery,
} from "#client/api.ts";
import { resolveContextMenuRowKey } from "#client/finding-context-menu.tsx";
import { FindingDetailView } from "#client/finding-detail-page.tsx";
import { remediationBrief } from "#client/triage/decision-panel.tsx";
import { Briefing } from "#client/triage/triage-page.tsx";
import { disposition } from "#client/format.ts";
import {
  filterFindings,
  findingsFigures,
  FindingsTableView,
  type FindingsFilterState,
} from "#client/findings-table.tsx";
import { SecurityHomeCardView } from "#client/home-card.tsx";
import { securityPaletteSearch } from "#client/hub-client.tsx";
import { registerSecurityShortcuts } from "#client/layout.tsx";
import { filterLearnings, LearningsListView } from "#client/learnings-page.tsx";
import { notesDrafts, securityLinks } from "#client/paths.ts";
import { ScansTableView } from "#client/scans-page.tsx";
import {
  securityFindingsSearch,
  securityLearningsSearch,
  securitySurfaceSearch,
} from "#client/search.ts";
import {
  AttackSurfaceMatrix,
  surfaceFigures,
  type SurfaceFilterState,
} from "#client/surface-matrix.tsx";
import { PointConnectionsSection } from "#client/point-connections.tsx";
import { parseOptionalInt } from "#client/ui.tsx";
import {
  makeFinding,
  makeFindingDetail,
  makeKpis,
  makeLearning,
  makePointSummary,
  makeProject,
  makeScan,
  makeSubmodule,
  makeTile,
} from "#client/test-fixtures.ts";

const render = (node: ReactNode): string => renderWithRouter(node);

describe("curated security briefing", () => {
  it("returns deferred work for review on expiry or changed evidence", () => {
    const until = "2027-02-01T00:00:00.000Z";
    const row = makeFinding({
      decisions: [
        {
          action: "defer",
          until,
          rationale: "Wait for patch",
          actor: "operator",
          at: "2027-01-01T00:00:00.000Z",
        },
      ],
    });
    const now = Date.parse(until);
    expect(disposition(row, now - 1)).toBe("later");
    expect(disposition(row, now)).toBe("review");
    expect(disposition({ ...row, decisionStale: true }, now - 1)).toBe(
      "review",
    );
    expect(
      render(
        <Briefing
          rows={[row]}
          projectSlug="monorepo"
          now={now - 1}
          decisions={false}
        />,
      ),
    ).not.toContain(row.title);
    expect(
      render(
        <Briefing
          rows={[row]}
          projectSlug="monorepo"
          now={now}
          decisions={false}
        />,
      ),
    ).toContain(row.title);
  });
  it("prepares a manual brief with evidence and no reproduction payload", () => {
    const row = makeFindingDetail();
    const brief = remediationBrief(row);
    expect(brief).toContain(row.identifier);
    expect(brief).toContain(row.impact);
    expect(brief).not.toContain(row.reproduction);
  });
});

function trpcResponse(status: number, body: unknown): Response {
  return Response.json(body, {
    status,
    headers: { "content-type": "application/json" },
  });
}

function trpcValue(data: unknown): Response {
  return trpcResponse(200, { result: { data } });
}

function trpcError(code: string, status: number): Response {
  return trpcResponse(status, { error: { message: code, data: { code } } });
}

const noop = (): void => {
  // Static render callback stub.
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("security wire client query outcomes", () => {
  it("resolves viewer and clears cached reads on FORBIDDEN", async () => {
    const client = new QueryClient();
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(trpcValue(null))
      .mockResolvedValueOnce(trpcValue([makeProject()]))
      .mockResolvedValueOnce(trpcError("FORBIDDEN", 403));
    vi.stubGlobal("fetch", fetchMock);

    const viewerObs = new QueryObserver(client, viewerQuery());
    expect(Loaded.fromQueryOutcome(await viewerObs.refetch())).toMatchObject({
      status: "done",
      data: null,
    });

    const projectsObs = new QueryObserver(client, projectsQuery());
    expect(Loaded.fromQueryOutcome(await projectsObs.refetch())).toMatchObject({
      status: "done",
      data: [expect.objectContaining({ slug: "monorepo" })],
    });

    const findingsObs = new QueryObserver(client, findingsQuery({ limit: 50 }));
    expect(Loaded.fromQueryOutcome(await findingsObs.refetch()).status).toBe(
      "error",
    );
    expect(client.getQueryData(projectsQuery().queryKey)).toMatchObject({
      kind: "unavailable",
    });
  });
});

describe("attack surface map", () => {
  const emptyFilter: SurfaceFilterState = {
    q: "",
    exposure: "",
    status: "",
    lane: "",
    onlyWithFindings: false,
  };

  it("computes the 4 KPI figures with warning/error severity rules", () => {
    const figures = surfaceFigures(makeKpis());
    expect(figures.map((fig) => fig.label)).toEqual([
      "Verified",
      "Stale / unverified",
      "Mapped points",
      "Open findings",
    ]);
    expect(figures[0]?.value).toBe("60%");
    expect(figures[1]?.severity).toBe("warning");
    expect(figures[2]?.value).toBe(10);
    expect(figures[3]?.severity).toBe("error");
  });

  it("renders submodules, 5 lanes, tile tones, and +N overflow button", () => {
    const manyTiles = Array.from({ length: 16 }, (_, index) =>
      makeTile({
        id: `22222222-2222-4222-8222-2222222223${String(index).padStart(2, "0")}`,
        title: `Endpoint ${String(index + 1)}`,
      }),
    );
    const baseSub = makeSubmodule();
    const overflowingSub = makeSubmodule({
      lanes: {
        ...baseSub.lanes,
        entry_point: {
          ...baseSub.lanes.entry_point,
          tiles: manyTiles,
          totalCount: manyTiles.length,
        },
      },
    });
    const html = render(
      <AttackSurfaceMatrix
        submodules={[overflowingSub]}
        filter={emptyFilter}
        selectedPointId={manyTiles[0]?.id ?? null}
        onSelectPoint={noop}
        onOpenLaneDrawer={noop}
      />,
    );
    expect(html).toContain("Hub Dashboard");
    expect(html).toContain("Entry points");
    expect(html).toContain("Trust boundaries");
    expect(html).toContain("Access control");
    expect(html).toContain("Sinks");
    expect(html).toContain("Security config");
    expect(html).toContain('data-tone="verified"');
    expect(html).toContain('data-selected="true"');
    expect(html).toContain("+2");
  });

  it("filters tiles when onlyWithFindings is enabled", () => {
    const html = render(
      <AttackSurfaceMatrix
        submodules={[makeSubmodule()]}
        filter={{ ...emptyFilter, onlyWithFindings: true }}
        selectedPointId={null}
        onSelectPoint={noop}
        onOpenLaneDrawer={noop}
      />,
    );
    expect(html).toContain("GET /api/preview");
    expect(html).not.toContain("POST /api/webhooks/github");
  });

  it("renders point connections section for inspector flows", () => {
    const point = {
      ...makePointSummary(),
      outgoing: [
        {
          id: "88888888-8888-4888-8888-888888888801",
          projectId: "11111111-1111-4111-8111-111111111111",
          fromPointId: "22222222-2222-4222-8222-222222222202",
          fromPointKey: "alert-dashboard:entry_point:preview",
          fromPointTitle: "GET /api/preview",
          fromPointLane: "entry_point" as const,
          toPointId: "22222222-2222-4222-8222-222222222203",
          toPointKey: "alert-dashboard:sink:fetch",
          toPointTitle: "fetchExternalPreview",
          toPointLane: "sink" as const,
          relation: "flows_to",
          note: "",
          createdAt: "2026-12-07T18:00:00.000Z",
        },
      ],
      incoming: [],
      findings: [makeFinding()],
    };
    const html = renderWithRouter(
      <PointConnectionsSection
        point={point}
        actor={BROWSER_ACTOR}
        projectSlug="monorepo"
        allPoints={[]}
        onSelectPoint={noop}
        onError={noop}
      />,
      { queryClient: new QueryClient() },
    );
    expect(html).toContain("Connections (1)");
    expect(html).toContain("fetchExternalPreview");
    expect(html).toContain("flows_to");
  });
});

describe("findings focus mode and detail view", () => {
  const defaultFilter: FindingsFilterState = {
    q: "",
    severity: "",
    status: "",
    category: "",
    submodule: "",
    project: "",
    focusParam: undefined,
  };

  it("hides low/info and closed findings in default Focus mode and shows a banner", () => {
    const findings = [
      makeFinding({
        id: "f1",
        number: 1,
        identifier: "SEC-1",
        severity: "high",
        status: "open",
      }),
      makeFinding({
        id: "f2",
        number: 2,
        identifier: "SEC-2",
        severity: "low",
        status: "open",
      }),
      makeFinding({
        id: "f3",
        number: 3,
        identifier: "SEC-3",
        severity: "high",
        status: "fixed",
      }),
    ];

    const focused = filterFindings(findings, defaultFilter);
    expect(focused.focusActive).toBe(true);
    expect(focused.visible.map((item) => item.identifier)).toEqual(["SEC-1"]);
    expect(focused.hiddenByFocus).toBe(2);

    const html = render(
      <FindingsTableView
        findings={findings}
        filter={defaultFilter}
        onPatchFilter={noop}
      />,
    );
    expect(html).toContain("SEC-1");
    expect(html).not.toContain("SEC-2");
    expect(html).toContain(
      "Focus mode hides 2 lower-severity, postponed or closed findings.",
    );
    expect(html).toContain("Guide ready");

    const allHtml = render(
      <FindingsTableView
        findings={findings}
        filter={{ ...defaultFilter, focusParam: "0" }}
        onPatchFilter={noop}
      />,
    );
    expect(allHtml).toContain("SEC-2");
    expect(allHtml).toContain("SEC-3");
    expect(allHtml).not.toContain("Focus mode hides");
  });

  it("computes findings summary figures", () => {
    const figures = findingsFigures([
      makeFinding({ severity: "critical", status: "open" }),
      makeFinding({
        id: "f2",
        number: 2,
        identifier: "SEC-2",
        severity: "medium",
        status: "in_progress",
      }),
      makeFinding({
        id: "f3",
        number: 3,
        identifier: "SEC-3",
        severity: "low",
        status: "fixed",
      }),
    ]);
    expect(figures.find((item) => item.label === "Open")?.value).toBe(2);
    expect(
      figures.find((item) => item.label === "Critical / High")?.value,
    ).toBe(1);
    expect(figures.find((item) => item.label === "Closed")?.value).toBe(1);
  });

  it("renders finding detail markdown, linked points, and false-positive learning prompt", () => {
    const html = render(
      <FindingDetailView
        finding={makeFindingDetail({ status: "false_positive" })}
        projectSlug="monorepo"
        onStatusChange={noop}
        statusPending={false}
        statusError={null}
        onOpenEdit={noop}
        onOpenLearning={noop}
        onOpenDelete={noop}
      />,
    );
    expect(html).toContain("SEC-12");
    expect(html).toContain("CWE-918");
    expect(html).toContain("<code>fetch(url)</code>");
    expect(html).toContain("169.254.169.254");
    expect(html).toContain(
      'href="/security/monorepo?point=22222222-2222-4222-8222-222222222202"',
    );
    expect(html).toContain("Save as learning");
  });
});

describe("scans, learnings, home card, search params, and palette search", () => {
  it("renders scan history and learnings views", () => {
    const scansHtml = render(
      <ScansTableView scans={[makeScan()]} onSelectScan={noop} />,
    );
    expect(scansHtml).toContain("Hub auth &amp; SSRF pass");
    expect(scansHtml).toContain("PR #142");
    expect(scansHtml).toContain("abcdef1234");

    const learnings = [
      makeLearning(),
      makeLearning({
        id: "77777777-7777-4777-8777-777777777702",
        title: "CSP nonce rotation",
        tags: ["csp"],
      }),
    ];
    expect(
      filterLearnings(learnings, { q: "", submodule: "", tag: "csp" }).map(
        (item) => item.title,
      ),
    ).toEqual(["CSP nonce rotation"]);

    const learningsHtml = render(
      <LearningsListView
        learnings={learnings}
        filter={{ q: "", submodule: "", tag: "" }}
        submodules={[]}
        onPatchFilter={noop}
        onEdit={noop}
        onDelete={noop}
      />,
    );
    expect(learningsHtml).toContain(
      "Tailscale ingress injects viewer identity",
    );
    expect(learningsHtml).toContain("<code>tailscale-ingress</code>");
  });

  it("renders compact Home card with project coverage and open critical/high findings", () => {
    const html = render(
      <SecurityHomeCardView
        projects={[makeProject()]}
        findings={[makeFinding()]}
      />,
    );
    expect(html).toContain("60%");
    expect(html).toContain("6/10 points");
    expect(html).toContain("High / critical");
    expect(html).toContain('href="/security/monorepo/findings/SEC-12"');
  });

  it("validates URL search parameters and drops invalid values", () => {
    expect(
      securitySurfaceSearch({
        lane: "sink",
        status: "stale",
        exposure: "public",
        findings: "1",
        q: "webhook",
        point: "abc",
      }),
    ).toEqual({
      lane: "sink",
      status: "stale",
      exposure: "public",
      findings: "1",
      q: "webhook",
      point: "abc",
    });
    expect(securitySurfaceSearch({ lane: "invalid", findings: "yes" })).toEqual(
      {},
    );
    expect(
      securityFindingsSearch({
        severity: "high",
        focus: "0",
        project: "monorepo",
      }),
    ).toEqual({ severity: "high", focus: "0", project: "monorepo" });
    expect(securityLearningsSearch({ tag: "auth", submodule: "hub" })).toEqual({
      tag: "auth",
      submodule: "hub",
    });
  });

  it("searches findings by SEC-N, CWE, title, and projects in palette search", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string | URL) => {
        const path = String(url);
        if (path.includes("listProjects")) {
          return Promise.resolve(trpcValue([makeProject()]));
        }
        if (path.includes("getFinding")) {
          if (path.includes("SEC-99")) {
            return Promise.resolve(
              trpcValue(
                makeFindingDetail({
                  id: "00000000-0000-4000-8000-000000000099",
                  number: 99,
                  identifier: "SEC-99",
                  projectSlug: "dotfiles",
                  title: "Remote command injection",
                }),
              ),
            );
          }
          return Promise.resolve(trpcError("NOT_FOUND", 404));
        }
        return Promise.resolve(trpcValue([makeFinding()]));
      }),
    );
    const signal = new AbortController().signal;

    const byRef = await securityPaletteSearch("sec-12", signal);
    expect(byRef[0]).toMatchObject({
      to: "/security/monorepo/findings/SEC-12",
      group: "Security",
    });

    const byCwe = await securityPaletteSearch("CWE-918", signal);
    expect(byCwe[0]?.to).toBe("/security/monorepo/findings/SEC-12");

    const byProject = await securityPaletteSearch("monorepo", signal);
    expect(byProject.some((item) => item.to === "/security/monorepo")).toBe(
      true,
    );

    const directJump = await securityPaletteSearch("SEC-99", signal);
    expect(directJump[0]).toMatchObject({
      label: "SEC-99 · Remote command injection",
      to: "/security/dotfiles/findings/SEC-99",
    });

    expect(parseOptionalInt("1e3")).toBe(1000);
    expect(parseOptionalInt("42")).toBe(42);
    expect(parseOptionalInt("12px")).toBeNull();
    expect(parseOptionalInt("1.5")).toBeNull();
  });
});

describe("security console polish: FK links, context menu, shortcuts, and draft storage", () => {
  it("builds clickable FK links and CLI commands safely", () => {
    expect(securityLinks.trackerIssue("AI-401")).toBe("/issues/AI-401");
    expect(securityLinks.findingCliCommand("SEC-12")).toBe(
      "toolkit security findings get SEC-12",
    );
    expect(securityLinks.githubCommit("abcdef123456")).toBe(
      "https://github.com/shepherdjerred/monorepo/commit/abcdef123456",
    );
    expect(
      securityLinks.githubCommit(
        "abcdef123456",
        "https://github.com/shepherdjerred/dotfiles.git",
      ),
    ).toBe("https://github.com/shepherdjerred/dotfiles/commit/abcdef123456");
    expect(securityLinks.githubPullRequest(142)).toBe(
      "https://github.com/shepherdjerred/monorepo/pull/142",
    );
    expect(
      securityLinks.githubPullRequest(
        7,
        "https://github.com/shepherdjerred/dotfiles/",
      ),
    ).toBe("https://github.com/shepherdjerred/dotfiles/pull/7");
    expect(
      securityLinks.githubCommit("abc", ["java", "script:alert(1)"].join("")),
    ).toBeNull();
    expect(
      securityLinks.githubCommit("abc", "https://gitlab.example.com/a/b"),
    ).toBeNull();
    expect(securityLinks.githubPullRequest(0)).toBeNull();
  });

  it("renders clickable stored-FK links in finding detail and scans views", () => {
    const detailHtml = render(
      <FindingDetailView
        finding={makeFindingDetail()}
        projectSlug="monorepo"
        repoUrl="https://github.com/shepherdjerred/monorepo"
        onStatusChange={noop}
        statusPending={false}
        statusError={null}
        onSaveNotes={() => Promise.resolve()}
        onOpenEdit={noop}
        onOpenLearning={noop}
        onOpenDelete={noop}
      />,
    );
    expect(detailHtml).toContain('href="/issues/AI-401"');
    expect(detailHtml).toContain(
      'href="https://github.com/shepherdjerred/monorepo/commit/abcdef123456"',
    );
    expect(detailHtml).toContain("Notes (Markdown)");

    const scansHtml = render(
      <ScansTableView
        scans={[makeScan()]}
        repoUrl="https://github.com/shepherdjerred/monorepo"
        onSelectScan={noop}
      />,
    );
    expect(scansHtml).toContain(
      'href="https://github.com/shepherdjerred/monorepo/pull/142"',
    );
    expect(scansHtml).toContain(
      'href="https://github.com/shepherdjerred/monorepo/commit/abcdef123456"',
    );
  });

  it("resolves context menu row keys from clicked row or keyboard current row", () => {
    const clickedRow = { dataset: { key: "finding-1" } };
    const currentRow = { dataset: { key: "finding-2" } };
    const container = {
      querySelector: (selector: string) =>
        selector === "tr[data-current][data-key]" ? currentRow : null,
    };
    expect(resolveContextMenuRowKey(clickedRow, container)).toBe("finding-1");
    expect(resolveContextMenuRowKey(null, container)).toBe("finding-2");
    expect(resolveContextMenuRowKey(null, null)).toBeNull();
  });

  it("registers and cleans up security navigation and help shortcuts", () => {
    const registry = createShortcutRegistry({
      target: null,
      groups: ["Navigation", "General"],
    });
    const navigate = vi.fn();
    const openShortcuts = vi.fn();
    const focusSearch = vi.fn(() => true);

    const dispose = registerSecurityShortcuts(registry, {
      projectSlug: "monorepo",
      navigate,
      openShortcuts,
      focusSearch,
    });
    const ids = registry
      .sheet()
      .flatMap((group) => group.shortcuts.map((item) => item.id));
    expect(ids).toContain("sec-nav-surface");
    expect(ids).toContain("sec-nav-findings");
    expect(ids).toContain("sec-focus-search");
    expect(ids).toContain("sec-help");

    dispose();
    expect(registry.sheet()).toEqual([]);
  });

  it("persists and clears notes drafts in sessionStorage safely", () => {
    const backing = new Map<string, string>();
    const fakeStorage = {
      getItem: (key: string) => backing.get(key) ?? null,
      setItem: (key: string, value: string) => {
        backing.set(key, value);
      },
      removeItem: (key: string) => {
        backing.delete(key);
      },
    };

    const pointKey = notesDrafts.pointKey("pt-1");
    const findingKey = notesDrafts.findingKey("fd-1");
    expect(notesDrafts.read(pointKey, fakeStorage)).toBeNull();

    notesDrafts.write(pointKey, "Unsaved audit draft", fakeStorage);
    notesDrafts.write(findingKey, "Unsaved finding note", fakeStorage);
    expect(notesDrafts.read(pointKey, fakeStorage)).toBe("Unsaved audit draft");
    expect(notesDrafts.read(findingKey, fakeStorage)).toBe(
      "Unsaved finding note",
    );

    notesDrafts.clear(pointKey, fakeStorage);
    expect(notesDrafts.read(pointKey, fakeStorage)).toBeNull();
    expect(notesDrafts.read(findingKey, fakeStorage)).toBe(
      "Unsaved finding note",
    );

    const brokenStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    expect(notesDrafts.read(pointKey, brokenStorage)).toBeNull();
    expect(() => {
      notesDrafts.write(pointKey, "x", brokenStorage);
      notesDrafts.clear(pointKey, brokenStorage);
    }).not.toThrow();
  });
});

describe("finding detail Mentioned in backlinks", () => {
  it("renders Mentioned in backlinks with EntityChip, RichText, and unavailable warnings", () => {
    const finding = makeFindingDetail({ identifier: "SEC-12" });
    const withMentions = render(
      <FindingDetailView
        finding={finding}
        projectSlug="monorepo"
        mentions={{
          ref: "SEC-12",
          items: [
            {
              kind: "tracker-issue",
              identifier: "AI-402",
              title: "Harden auth proxy headers",
              url: "https://tracker.tailnet-1a49.ts.net/issues/AI-402",
              status: "In Progress",
              updatedAt: "2026-12-30T07:00:00.000Z",
              snippet: "Tracks remediation for SEC-12 and INC-19.",
              reasons: ["mention"],
            },
          ],
          sources: [{ source: "tracker", status: "ok" }],
        }}
        onStatusChange={noop}
        statusPending={false}
        statusError={null}
        onOpenEdit={noop}
        onOpenLearning={noop}
        onOpenDelete={noop}
      />,
    );
    expect(withMentions).toContain("Mentioned in");
    expect(withMentions).toContain("AI-402");
    expect(withMentions).toContain("Harden auth proxy headers");
    expect(withMentions).toContain("INC-19");

    const partialUnavailable = render(
      <FindingDetailView
        finding={finding}
        projectSlug="monorepo"
        mentions={{
          ref: "SEC-12",
          items: [],
          sources: [
            {
              source: "tracker",
              status: "unavailable",
              error: "Timed out after 2500ms",
            },
            { source: "incidents", status: "ok" },
          ],
        }}
        onStatusChange={noop}
        statusPending={false}
        statusError={null}
        onOpenEdit={noop}
        onOpenLearning={noop}
        onOpenDelete={noop}
      />,
    );
    expect(partialUnavailable).toContain("Partial results");
    expect(partialUnavailable).toContain("tracker: Timed out after 2500ms");
    expect(partialUnavailable).not.toContain("Not mentioned elsewhere yet.");

    const emptyOk = render(
      <FindingDetailView
        finding={finding}
        projectSlug="monorepo"
        mentions={{
          ref: "SEC-12",
          items: [],
          sources: [{ source: "tracker", status: "ok" }],
        }}
        onStatusChange={noop}
        statusPending={false}
        statusError={null}
        onOpenEdit={noop}
        onOpenLearning={noop}
        onOpenDelete={noop}
      />,
    );
    expect(emptyOk).toContain("Not mentioned elsewhere yet.");
  });
});
