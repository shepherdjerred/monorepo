import { Loaded } from "@shepherdjerred/loaded/index.ts";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { renderWithRouter } from "@shepherdjerred/console-client/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { Command, IncidentLink } from "#shared/contract.ts";
import {
  BROWSER_ACTOR,
  incidentDetailQuery,
  incidentListQuery,
  IncidentsApiError,
  mutateIncident,
  runIncidentMutation,
  viewerQuery,
} from "#client/api.ts";
import { CommandPanel, type RunCommand } from "#client/detail-command.tsx";
import { declareInput, DuplicateNotice } from "#client/declare-page.tsx";
import { LinksList } from "#client/detail-sections.tsx";
import { HomeCardView } from "#client/home-card.tsx";
import { incidentsPaletteSearch } from "#client/hub-client.tsx";
import { IncidentTable } from "#client/incident-table.tsx";
import { listFigures, listFilter } from "#client/list-page.tsx";
import { ALL_KINDS } from "#client/list-search.ts";
import {
  actorRecord,
  detail,
  dispatching,
  FIXER,
  NOW_MS,
  owned,
  summary,
  unowned,
  VIEWER_KEY,
} from "#client/test-records.ts";
import { errorMessage } from "#client/ui.tsx";

const render = (node: ReactNode): string => renderWithRouter(node);

const unusedRun: RunCommand = () =>
  Promise.reject(new Error("static renders never run commands"));

function trpcResponse(status: number, body: unknown): Response {
  return Response.json(body, {
    status,
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

function trpcValue(data: unknown): Response {
  return trpcResponse(200, { result: { data } });
}

function trpcError(code: string, status: number): Response {
  return trpcResponse(status, { error: { message: code, data: { code } } });
}

describe("incident query outcomes", () => {
  it("keeps a valid anonymous viewer distinct from a pending viewer", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(trpcValue(null)));
    const viewer = new QueryObserver(new QueryClient(), viewerQuery());
    expect(Loaded.fromQueryOutcome(viewer.getCurrentResult()).status).toBe(
      "loading",
    );
    expect(Loaded.fromQueryOutcome(await viewer.refetch())).toMatchObject({
      status: "done",
      data: null,
    });
  });

  it("preserves stale data on a refresh failure until a typed read denial", async () => {
    const client = new QueryClient();
    const record = detail();
    const list = incidentListQuery({ state: "open" });
    const detailOptions = incidentDetailQuery(record.identifier);
    const lateDetail = Promise.withResolvers<Response>();
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(trpcValue([summary()]))
      .mockResolvedValueOnce(trpcValue(record))
      .mockResolvedValueOnce(trpcValue(null))
      .mockResolvedValueOnce(trpcError("INTERNAL_SERVER_ERROR", 500))
      .mockImplementationOnce(() => lateDetail.promise)
      .mockResolvedValueOnce(trpcError("FORBIDDEN", 403))
      .mockResolvedValueOnce(trpcError("INTERNAL_SERVER_ERROR", 500))
      .mockResolvedValueOnce(trpcValue(record));
    vi.stubGlobal("fetch", fetch);

    const listObserver = new QueryObserver(client, list);
    const detailObserver = new QueryObserver(client, detailOptions);
    await listObserver.refetch();
    await detailObserver.refetch();
    await client.query(viewerQuery());
    expect(Loaded.fromQueryOutcome(await listObserver.refetch())).toMatchObject(
      {
        status: "degraded",
        data: [summary()],
      },
    );
    const refresh = detailObserver.refetch();
    const signal = fetch.mock.calls[4]?.[1]?.signal;

    expect(Loaded.fromQueryOutcome(await listObserver.refetch()).status).toBe(
      "error",
    );
    expect(signal?.aborted).toBe(true);
    lateDetail.resolve(trpcValue(record));
    await refresh;
    expect(client.getQueryData(viewerQuery().queryKey)).toMatchObject({
      kind: "unavailable",
    });
    expect(
      Loaded.fromQueryOutcome(await detailObserver.refetch()),
    ).toMatchObject({
      status: "error",
      errors: [{ error: { code: "FORBIDDEN" } }, { error: { status: 500 } }],
    });
    expect(
      Loaded.fromQueryOutcome(await detailObserver.refetch()),
    ).toMatchObject({ status: "done", data: record });
  });

  it("keeps a refused domain command separate from read access", async () => {
    const client = new QueryClient();
    const list = incidentListQuery({ state: "open" });
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(trpcValue([summary()]))
        .mockResolvedValueOnce(trpcError("FORBIDDEN", 403)),
    );
    await client.query(list);

    await expect(
      runIncidentMutation(client, "join", {
        actor: BROWSER_ACTOR,
        ref: "INC-4",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(client.getQueryData(list.queryKey)).toMatchObject({ kind: "data" });
  });
});

function linksHtml(link: Partial<IncidentLink>): string {
  return render(
    <LinksList
      incident={detail({
        links: [
          {
            id: "link-1",
            kind: "tracker-issue",
            ref: "AI-1698",
            createdAt: "2026-12-01T00:00:00.000Z",
            ...link,
          },
        ],
      })}
      trackerIssueHref={(identifier) =>
        `https://tracker.example/issues/${identifier}`
      }
    />,
  );
}

describe("incident links", () => {
  it("opens a Tracker issue recorded without a URL", () => {
    expect(linksHtml({})).toContain(
      'href="https://tracker.example/issues/AI-1698"',
    );
    expect(linksHtml({ ref: "ai-1698" })).toContain(
      'href="https://tracker.example/issues/AI-1698"',
    );
  });

  it("ignores a stored Tracker URL, which may use a retired path", () => {
    const markup = linksHtml({ url: "https://tracker.example/AI/issues/1698" });
    expect(markup).toContain('href="https://tracker.example/issues/AI-1698"');
    expect(markup).not.toContain("/AI/issues/");
  });

  it("leaves other links and unusable references alone", () => {
    expect(linksHtml({ ref: "the tracker one" })).not.toContain("href=");
    expect(linksHtml({ kind: "forum-thread", ref: "FM-12" })).not.toContain(
      "href=",
    );
    expect(
      linksHtml({
        kind: "pr",
        ref: "5145",
        url: "https://example.com/pull/5145",
      }),
    ).toContain('href="https://example.com/pull/5145"');
  });
});

function unownedFigure(command: Command) {
  return listFigures([summary({ command })], NOW_MS).find(
    (figure) => figure.label === "Unowned",
  )?.value;
}

describe("incident list", () => {
  it("shows id, severity, status, systems, command, signals, affected, and age per row", () => {
    const html = render(
      <IncidentTable
        caption="Open incidents"
        nowMs={NOW_MS}
        incidents={[
          summary({
            command: dispatching(60),
            firingSignals: 1,
            affectedCount: 2,
          }),
          summary({
            number: 3,
            title: "main is red",
            severity: "sev2",
            status: "identified",
            systems: ["main-ci"],
            command: owned(FIXER),
          }),
        ]}
      />,
    );
    expect(html).toContain("INC-4");
    expect(html).toContain("SEV1");
    expect(html).toContain("Investigating");
    expect(html).toContain("Delivery");
    expect(html).toContain("Dispatching to new session until");
    expect(html).toContain('href="/incidents/INC-3"');
    expect(html).toContain("Owned by claude-code · temporal-schedule-split");
    expect(html).toContain("25m");
    expect(html).toContain('data-label="Firing signals"');
  });

  it("says so when nothing matches", () => {
    expect(
      render(<IncidentTable caption="c" nowMs={NOW_MS} incidents={[]} />),
    ).toContain("No incidents match these filters.");
  });

  it("layers valid search params over the view's filter and ignores unknown values", () => {
    expect(listFilter("open", { system: "delivery" })).toEqual({
      state: "open",
      limit: 200,
      system: "delivery",
    });
    expect(
      listFilter("history", { kind: "maintenance", system: "nope" }),
    ).toEqual({ state: "resolved", limit: 200, kind: "maintenance" });
  });

  it("lets All kinds clear the Maintenance view's kind", () => {
    expect(listFilter("maintenance", {})).toEqual({
      state: "open",
      limit: 200,
      kind: "maintenance",
    });
    expect(listFilter("maintenance", { kind: ALL_KINDS })).toEqual({
      state: "open",
      limit: 200,
    });
    expect(listFilter("maintenance", { kind: "incident" })).toEqual({
      state: "open",
      limit: 200,
      kind: "incident",
    });
  });

  it("counts an incident whose dispatch lease lapsed as unowned", () => {
    expect(unownedFigure(dispatching(30))).toBe(0);
    expect(unownedFigure(dispatching(-1))).toBe(1);
  });
});

const ignoreNotice = (): void => {
  // Static renders never report.
};

function panelFor(command: Parameters<typeof detail>[0]): string {
  return render(
    <CommandPanel
      incident={detail(command)}
      actor={BROWSER_ACTOR}
      nowMs={NOW_MS}
      run={unusedRun}
      report={ignoreNotice}
    />,
  );
}

describe("command panel", () => {
  it("offers Take when the incident is unowned and eligible", () => {
    const html = panelFor({ command: unowned(-1) });
    expect(html).toContain("Unowned — takeover eligible now");
    expect(html).toContain("Take command");
    expect(html).not.toContain("Force take");
  });

  it("offers only Force take before the grace ends", () => {
    const html = panelFor({ command: unowned(8) });
    expect(html).toContain("Unowned — takeover eligible at");
    expect(html).not.toContain("Take command</button>");
    expect(html).toContain("Force take");
  });

  it("shows the dispatch lease and lets the viewer force past it", () => {
    const html = panelFor({ command: dispatching(45) });
    expect(html).toContain("Dispatching to new session until");
    expect(html).toContain("Lease held by codex · media-acquisition");
    expect(html).toContain("Force take");
  });

  it("shows maintenance as owned or not, without takeover language", () => {
    const html = panelFor({
      kind: "maintenance",
      status: "scheduled",
      systems: ["databases"],
      command: unowned(8),
    });
    expect(html).toContain("No owner");
    expect(html).toContain("Take ownership");
    expect(html).not.toContain("eligible");
    expect(html).not.toContain("Force take");
  });

  it("gives the commander Hand off and Release", () => {
    const html = panelFor({
      command: owned(actorRecord(VIEWER_KEY, { name: "Hub browser" })),
    });
    expect(html).toContain("Owned by Hub browser");
    expect(html).toContain("Hand off");
    expect(html).toContain("Release");
    expect(html).not.toContain("Force take");
  });
});

describe("declare", () => {
  const duplicatePayload = {
    error: {
      message: "INC-4 already covers delivery",
      code: -32_009,
      data: {
        code: "CONFLICT",
        httpStatus: 409,
        path: "declare",
        incident: {
          code: "duplicate-incident",
          existing: summary({ command: dispatching(30) }),
          systems: ["delivery"],
        },
      },
    },
  };

  it("surfaces a duplicate declaration as a typed conflict naming the existing incident", async () => {
    const fetch = vi.fn(() =>
      Promise.resolve(trpcResponse(409, duplicatePayload)),
    );
    vi.stubGlobal("fetch", fetch);
    const declared = mutateIncident("declare", {
      actor: BROWSER_ACTOR,
      title: "Delivery is stuck",
      systems: ["delivery"],
      exitCondition: "Deployments dispatch.",
    });
    await expect(declared).rejects.toMatchObject({
      name: "IncidentsApiError",
      code: "CONFLICT",
      status: 409,
      conflict: {
        code: "duplicate-incident",
        existing: { identifier: "INC-4" },
      },
    });
    expect(fetch).toHaveBeenCalledWith(
      "/api/incidents/trpc/declare",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("offers to join the existing incident instead", () => {
    const html = render(
      <DuplicateNotice
        duplicate={{
          code: "duplicate-incident",
          existing: summary({ command: dispatching(30) }),
          systems: ["delivery"],
        }}
        nowMs={NOW_MS}
        pending={false}
        onJoin={ignoreNotice}
      />,
    );
    expect(html).toContain("INC-4 already covers Delivery");
    expect(html).toContain("Join it instead");
    expect(html).toContain('href="/incidents/INC-4"');
  });

  it("builds the declare input from the form, keeping the window only for maintenance", () => {
    const form = new FormData();
    form.set("kind", "incident");
    form.set("title", "  Delivery is stuck ");
    form.set("severity", "sev1");
    form.append("systems", "delivery");
    form.append("systems", "argocd");
    form.set("components", "temporal-workers, , delivery-api");
    form.set("exitCondition", "Deployments dispatch.");
    form.set("scheduledStart", "2026-11-26T09:00");
    form.set("takeCommand", "on");
    expect(declareInput(form, BROWSER_ACTOR)).toEqual({
      actor: BROWSER_ACTOR,
      kind: "incident",
      title: "Delivery is stuck",
      severity: "sev1",
      systems: ["delivery", "argocd"],
      components: ["temporal-workers", "delivery-api"],
      exitCondition: "Deployments dispatch.",
      takeCommand: true,
    });
    form.set("kind", "maintenance");
    expect(declareInput(form, BROWSER_ACTOR).scheduledStart).toBe(
      new Date("2026-11-26T09:00").toISOString(),
    );
  });
});

describe("conflicts and Home", () => {
  it("explains a stale revision after the page refetches", () => {
    const error = new IncidentsApiError("Revision moved", "CONFLICT", 409, {
      code: "stale-revision",
      expectedRevision: 3,
      incident: summary({ revision: 5 }),
    });
    expect(errorMessage(error)).toBe(
      "INC-4 changed while you were working (now revision 5). The latest version is loaded; check it and try again.",
    );
  });

  it("lists open incidents and maintenance separately, and is calm when nothing is open", () => {
    expect(render(<HomeCardView incidents={[]} nowMs={NOW_MS} />)).toContain(
      "No open incidents.",
    );
    const html = render(
      <HomeCardView
        nowMs={NOW_MS}
        incidents={[
          summary({
            number: 2,
            kind: "maintenance",
            status: "scheduled",
            severity: "sev3",
            title: "PostgreSQL minor upgrade",
            scheduledStart: "2026-11-25T14:00:00.000Z",
          }),
          summary({ number: 5, severity: "sev2", title: "Grafana down" }),
          summary({ number: 4, severity: "sev1" }),
        ]}
      />,
    );
    expect(html.indexOf("INC-4")).toBeLessThan(html.indexOf("INC-5"));
    expect(html.indexOf("Maintenance windows")).toBeLessThan(
      html.indexOf("INC-2"),
    );
    expect(html.indexOf("INC-5")).toBeLessThan(
      html.indexOf("Maintenance windows"),
    );
  });

  it("finds incidents for the palette by INC id or title", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          trpcResponse(200, {
            result: {
              data: [
                summary(),
                summary({ number: 7, title: "Grafana is down" }),
              ],
            },
          }),
        ),
      ),
    );
    const signal = new AbortController().signal;
    expect(await incidentsPaletteSearch("inc-4", signal)).toEqual([
      expect.objectContaining({ to: "/incidents/INC-4", group: "Incidents" }),
    ]);
    const grafana = await incidentsPaletteSearch("grafana", signal);
    expect(grafana.map((result) => result.to)).toEqual(["/incidents/INC-7"]);
    expect(await incidentsPaletteSearch("INC-99", signal)).toEqual([
      expect.objectContaining({
        label: "Open INC-99",
        to: "/incidents/INC-99",
      }),
    ]);
  });
});
