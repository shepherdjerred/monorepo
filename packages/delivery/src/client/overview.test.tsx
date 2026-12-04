import { describe, expect, it } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import type {
  Attention,
  GridEnvironment,
  GridGroup,
  GridService,
} from "#shared/hub/hub-contract.ts";
import { GRID_KEY, keysForChange } from "./change-keys.ts";
import { AttentionPanel } from "./components/attention-panel.tsx";
import { OverviewPanels } from "./components/overview-panels.tsx";
import {
  foldHealthy,
  kindPanels,
  overviewFigures,
  serviceStanding,
  standingCounts,
} from "./routes/overview-model.ts";
import { renderWithRouter } from "./test-router.tsx";

function environment(
  id: string,
  overrides: Partial<GridEnvironment> = {},
): GridEnvironment {
  return {
    id,
    name: id.slice(id.indexOf("/") + 1),
    status: "succeeded",
    request: null,
    alarmedAt: null,
    recoveryRequired: false,
    acceptedRevision: 274,
    acceptedAt: "2026-11-01T00:00:00.000Z",
    approvalRequired: false,
    activeDeploymentId: null,
    promotesFrom: null,
    ...overrides,
  };
}

function service(
  id: string,
  environments: GridEnvironment[] = [environment(`${id}/prod`)],
): GridService {
  return { id, title: id.toUpperCase(), environments };
}

function group(
  id: string,
  kind: GridGroup["kind"],
  services: GridService[],
): GridGroup {
  return { id, title: `Group ${id}`, kind, services };
}

function attention(serviceId: string): Attention {
  return {
    kind: "failed",
    title: `${serviceId} prod deployment failed`,
    detail: "Sync timed out",
    at: "2026-11-01T00:00:00.000Z",
    target: { kind: "deployment", id: `${serviceId}-deployment` },
    serviceId,
  };
}

const scout = service("scout", [
  environment("scout/beta"),
  environment("scout/prod", {
    status: "awaiting_approval",
    promotesFrom: "scout/beta",
  }),
]);
const GROUPS: GridGroup[] = [
  group("delivery", "platform", [service("delivery")]),
  group("arcade", "product", [service("arcade")]),
  group("scout", "product", [scout]),
  group("sites", "product", [
    service("resume"),
    service("webring", [environment("webring/prod", { status: "failed" })]),
  ]),
  group("minecraft", "product", [
    service("router"),
    service("tsmc", [
      environment("tsmc/prod", { status: "failed", recoveryRequired: true }),
    ]),
  ]),
  group("gitops", "platform", [
    service("argocd"),
    service("secrets", []),
    service("flags", [
      environment("flags/prod", {
        status: "not_started",
        acceptedRevision: null,
        acceptedAt: null,
      }),
    ]),
  ]),
];

function layout(panels: ReturnType<typeof kindPanels>) {
  return panels.map((panel) => [
    panel.title,
    panel.ungrouped.map((entry) => entry.id),
    panel.groups.map((entry) => [
      entry.id,
      entry.services.map((member) => member.id),
    ]),
  ]);
}

function filtered(search: Parameters<typeof kindPanels>[2]) {
  return layout(kindPanels(GROUPS, [], search));
}

describe("overview panels model", () => {
  it("takes a service's most urgent environment as its standing", () => {
    expect(serviceStanding(service("arcade"))).toBe("succeeded");
    expect(serviceStanding(scout)).toBe("awaiting_approval");
    expect(
      serviceStanding(
        service("tsmc", [
          environment("tsmc/a", { status: "running" }),
          environment("tsmc/b", { status: "failed", recoveryRequired: true }),
          environment("tsmc/c", { status: "failed" }),
        ]),
      ),
    ).toBe("recovery_required");
    expect(serviceStanding(service("secrets", []))).toBe("no_environments");
  });

  it("makes one panel per catalog kind in catalog order, lone services before groups", () => {
    expect(layout(kindPanels(GROUPS, []))).toEqual([
      [
        "Products",
        ["arcade", "scout"],
        [
          ["sites", ["resume", "webring"]],
          ["minecraft", ["router", "tsmc"]],
        ],
      ],
      ["Platform", ["delivery"], [["gitops", ["argocd", "secrets", "flags"]]]],
    ]);
  });

  it("puts what needs attention first among the lone services and among the groups", () => {
    expect(
      layout(kindPanels(GROUPS, [attention("scout"), attention("tsmc")])),
    ).toEqual([
      [
        "Products",
        ["scout", "arcade"],
        [
          ["minecraft", ["router", "tsmc"]],
          ["sites", ["resume", "webring"]],
        ],
      ],
      ["Platform", ["delivery"], [["gitops", ["argocd", "secrets", "flags"]]]],
    ]);
  });

  it("filters by service name or id and by an environment's status", () => {
    expect(filtered({ q: "ARC" })).toEqual([["Products", ["arcade"], []]]);
    // A group of several keeps its heading when one of its services matches.
    expect(filtered({ q: "webring" })).toEqual([
      ["Products", [], [["sites", ["webring"]]]],
    ]);
    expect(filtered({ status: "failed" })).toEqual([
      [
        "Products",
        [],
        [
          ["sites", ["webring"]],
          ["minecraft", ["tsmc"]],
        ],
      ],
    ]);
    expect(filtered({ status: "not_started" })).toEqual([
      ["Platform", [], [["gitops", ["flags"]]]],
    ]);
    expect(filtered({ q: "no such service" })).toEqual([]);
  });

  it("sums the figure strip by each service's most urgent standing, and marks only the non-zero ones", () => {
    const figures = overviewFigures(GROUPS.flatMap((entry) => entry.services));
    expect(figures).toEqual([
      { label: "Services", value: 10 },
      { label: "Healthy", value: 5, severity: "ok" },
      { label: "Running", value: 0 },
      { label: "Waiting on someone", value: 1, severity: "warning" },
      { label: "Failing", value: 2, severity: "error" },
    ]);
  });

  it("counts services by standing, settled first, then by urgency", () => {
    const [products, platform] = kindPanels(GROUPS, []);
    expect(standingCounts(products?.services ?? [])).toEqual([
      { standing: "succeeded", count: 3 },
      { standing: "recovery_required", count: 1 },
      { standing: "failed", count: 1 },
      { standing: "awaiting_approval", count: 1 },
    ]);
    expect(standingCounts(platform?.services ?? [])).toEqual([
      { standing: "succeeded", count: 2 },
      { standing: "not_started", count: 1 },
      { standing: "no_environments", count: 1 },
    ]);
  });
});

function ids(list: readonly GridService[]) {
  return list.map((entry) => entry.id);
}

describe("folding healthy services on a phone", () => {
  it("names the services that need nobody: every environment succeeded and no attention item", () => {
    const [products, platform] = kindPanels(GROUPS, [attention("arcade")]);
    // Arcade succeeded but has an attention item; Scout waits for approval.
    expect([...(products?.healthy ?? [])].toSorted()).toEqual([
      "resume",
      "router",
    ]);
    // A service with no environments has nothing to watch; one not started
    // needs a look.
    expect([...(platform?.healthy ?? [])].toSorted()).toEqual([
      "argocd",
      "delivery",
      "secrets",
    ]);
  });

  it("folds healthy lone services and keeps the rest in sight", () => {
    const [products] = kindPanels(GROUPS, []);
    if (products === undefined) throw new Error("Expected the products panel");
    const lone = foldHealthy(products.ungrouped, products.healthy, false);
    expect(ids(lone.open)).toEqual(["scout"]);
    expect(ids(lone.settled)).toEqual(["arcade"]);
  });

  it("folds a group only when all of it is healthy, and keeps a mixed group whole", () => {
    const [products] = kindPanels(GROUPS, []);
    if (products === undefined) throw new Error("Expected the products panel");
    const [sites, minecraft] = products.groups;
    const mixed = foldHealthy(sites?.services ?? [], products.healthy, true);
    expect(ids(mixed.open)).toEqual(["resume", "webring"]);
    expect(mixed.settled).toEqual([]);
    const settled = foldHealthy(
      sites?.services.filter((entry) => entry.id === "resume") ?? [],
      products.healthy,
      true,
    );
    expect(ids(settled.open)).toEqual([]);
    expect(ids(settled.settled)).toEqual(["resume"]);
    expect(
      foldHealthy(minecraft?.services ?? [], products.healthy, true).settled,
    ).toEqual([]);
  });
});

/** The words of one tally's counts in rendered markup, by its label. */
function tally(html: string, label: string) {
  const start = html.indexOf(`aria-label="${label}">`);
  const list = html.slice(start, html.indexOf("</ul>", start));
  return [...list.matchAll(/ui-glyph-label">(?<words>[^<]+)/gu)].map(
    (match) => match.groups?.["words"],
  );
}

describe("overview panels markup", () => {
  const html = renderWithRouter(
    <OverviewPanels panels={kindPanels(GROUPS, [])} />,
  );

  it("names each kind panel and each group of several by its heading", () => {
    expect(html).toMatch(
      /<section class="ui-section" aria-labelledby="(?<id>[^"]+)"><div class="ui-section-head"><h2 class="ui-section-title" id="\k<id>">Products<\/h2>/u,
    );
    expect(html).toMatch(
      /<section class="ui-section" aria-labelledby="(?<id>[^"]+)"><div class="ui-section-head"><h3 class="ui-section-title" id="\k<id>">Group sites<\/h3>/u,
    );
    expect(html).toContain(">Products</h2>");
    expect(html).toContain(">Group sites</h3>");
    // A lone service is a row with no group heading of its own.
    expect(html).not.toContain("Group arcade");
  });

  it("states each count as glyph, words and color", () => {
    expect(html).toMatch(
      /<ul class="overview-counts" aria-label="Products by status"><li><span class="ui-glyph" data-sev="ok"><svg[^>]*class="[^"]*ui-glyph-icon" aria-hidden="true">.*?<\/svg><span class="ui-glyph-label">1 ok<\/span><\/span><\/li>/u,
    );
    expect(html).toContain(
      '<span class="ui-glyph-label">1 recovery required</span>',
    );
    expect(html).toContain(
      '<span class="ui-glyph-label">1 no environments</span>',
    );
  });

  it("counts in a panel's tally only the tiles directly under it, and in each group's its own", () => {
    // Arcade and Scout sit under Products; Webring and TSMC under their groups.
    expect(tally(html, "Products by status")).toEqual([
      "1 ok",
      "1 awaiting approval",
    ]);
    expect(tally(html, "Group sites by status")).toEqual(["1 ok", "1 failed"]);
    expect(tally(html, "Group minecraft by status")).toEqual([
      "1 ok",
      "1 recovery required",
    ]);
  });

  it("links a tile to its pipeline and each chip to its environment", () => {
    expect(html).toContain(
      '<a class="overview-service" href="/pipelines/scout">SCOUT</a>',
    );
    expect(html).toContain(
      '<ol class="overview-environments" aria-label="SCOUT environments">',
    );
    expect(html).toContain('href="/environments/scout/beta"');
    expect(html).toContain('href="/environments/scout/prod"');
    expect(html).toContain('<span class="ui-muted">No environments</span>');
  });

  it("keeps a chip's status words, revision and age in its accessible text", () => {
    expect(html).toMatch(
      /<a class="env-link" href="\/environments\/arcade\/prod"><span class="env-name">prod<\/span><span class="ui-glyph" data-sev="ok"><svg[^>]*aria-hidden="true">.*?<\/svg><span class="ui-sr-only">succeeded<\/span><\/span><span class="overview-accepted"><span class="revision">r274<\/span><span class="ui-sr-only"> accepted <\/span>/u,
    );
    // Recovery outranks the failed status it was left with.
    expect(html).toMatch(
      /<span class="ui-glyph" data-sev="error"><svg[^>]*aria-hidden="true">.*?<\/svg><span class="ui-glyph-label">recovery required<\/span><\/span>/u,
    );
    // Nothing accepted: no revision and no age to show.
    expect(html).toContain(
      '<span class="ui-glyph-label">not started</span></span></a>',
    );
  });

  it("shows a newer request beside the accepted release, each with its own revision", () => {
    const chips = renderWithRouter(
      <OverviewPanels
        panels={kindPanels(
          [
            group("scout", "product", [
              service("scout", [
                environment("scout/prod", {
                  status: "canceled",
                  request: { deploymentId: "r293", revision: 293 },
                }),
              ]),
            ]),
          ],
          [],
        )}
      />,
    );
    // The accepted release keeps a status of its own beside the newer request's.
    expect(chips).toMatch(
      /<a class="env-link" href="\/environments\/scout\/prod"><span class="env-name">prod<\/span><span class="ui-glyph" data-sev="ok"><svg[^>]*aria-hidden="true">.*?<\/svg><span class="ui-glyph-label">accepted<\/span><\/span><span class="overview-accepted"><span class="revision">r274<\/span><time/u,
    );
    expect(chips).toMatch(
      /<span class="ui-glyph" data-sev="unknown"><svg[^>]*aria-hidden="true">.*?<\/svg><span class="ui-glyph-label">r293 canceled<\/span><\/span><\/a>/u,
    );
    // The accepted release never borrows the request's status.
    expect(chips).not.toContain("r274 canceled");
  });

  it("says a worker retirement is queued apart from the accepted release, never as a pending release", () => {
    const retiring = service("scout", [
      environment("scout/beta", {
        acceptedRevision: 338,
        maintenance: {
          kind: "retire-host",
          status: "queued",
          deploymentId: "retire",
        },
      }),
    ]);
    // The environment stands where the release that accepted it left it.
    expect(serviceStanding(retiring)).toBe("succeeded");
    const chip = renderWithRouter(
      <OverviewPanels
        panels={kindPanels([group("scout", "product", [retiring])], [])}
      />,
    );
    expect(chip).toContain(
      '<span class="ui-glyph-label">worker retirement queued</span>',
    );
    expect(chip).toContain('<span class="revision">r338</span>');
    expect(chip).toMatch(
      /<span class="ui-glyph" data-sev="warning"><svg[^>]*aria-hidden="true">.*?<\/svg><span class="ui-glyph-label">worker retirement queued<\/span><\/span>/u,
    );
    expect(chip).not.toContain("r338 queued");
  });

  it("marks a firing monitor alarm on the accepted release", () => {
    const alarmed = service("arcade", [
      environment("arcade/prod", { alarmedAt: "2026-11-02T00:00:00.000Z" }),
    ]);
    expect(serviceStanding(alarmed)).toBe("alarmed");
    expect(
      serviceStanding(
        service("arcade", [
          environment("arcade/prod", {
            alarmedAt: "2026-11-02T00:00:00.000Z",
            status: "failed",
            recoveryRequired: true,
          }),
        ]),
      ),
    ).toBe("recovery_required");
    expect(
      renderWithRouter(
        <OverviewPanels
          panels={kindPanels([group("arcade", "product", [alarmed])], [])}
        />,
      ),
    ).toMatch(
      /<span class="ui-glyph" data-sev="error"><svg[^>]*aria-hidden="true">.*?<\/svg><span class="ui-glyph-label">alarm firing<\/span><\/span>/u,
    );
  });

  it("draws an arrow only before a stage that promotes from the one beside it", () => {
    expect(html.match(/class="overview-arrow"/gu)).toHaveLength(1);
    expect(html).toContain(
      '<li class="overview-environment"><span class="overview-arrow" aria-hidden="true">→</span>' +
        '<a class="env-link" href="/environments/scout/prod"',
    );
  });
});

describe("attention panel", () => {
  it("renders nothing when there is nothing to act on", () => {
    expect(renderWithRouter(<AttentionPanel items={[]} />)).toBe("");
  });

  it("keeps its region name and links each item to its target", () => {
    const html = renderWithRouter(
      <AttentionPanel items={[attention("arcade")]} />,
    );
    expect(html).toMatch(
      /<section class="ui-section" aria-labelledby="(?<id>[^"]+)"><div class="ui-section-head"><h2 class="ui-section-title" id="\k<id>">Needs attention<\/h2><span class="ui-count">1 item<\/span>/u,
    );
    expect(html).toContain(">Needs attention</h2>");
    expect(html).toContain('<span class="ui-count">1 item</span>');
    expect(html).toContain(
      '<a href="/deployments/arcade-deployment">arcade prod deployment failed</a>',
    );
  });

  it("puts each item's kind, lead, summary and time in their own cells", () => {
    const html = renderWithRouter(
      <AttentionPanel items={[attention("arcade")]} />,
    );
    expect(html).toMatch(
      /<li class="attention-row"><span class="attention-kind"><span class="ui-chip" data-kind="tag" data-sev="error">Failed<\/span><\/span><span class="attention-lead"><a href="[^"]+">[^<]+<\/a><\/span><span class="ui-muted attention-summary" data-part="summary">[^<]*<\/span><span class="attention-when"><time /u,
    );
  });

  it("lists every item unless asked to collapse, and keeps the list's own semantics when it does", () => {
    const items = ["a", "b", "c", "d", "e", "f", "g"].map((id) => ({
      ...attention(id),
      target: { kind: "deployment" as const, id },
    }));
    const all = renderWithRouter(<AttentionPanel items={items} />);
    expect(all.match(/<li /gu)).toHaveLength(7);
    expect(all).not.toContain("Show all");
    const collapsed = renderWithRouter(
      <AttentionPanel items={items} collapseAfter={5} />,
    );
    expect(collapsed.match(/<li /gu)).toHaveLength(5);
    expect(collapsed).toContain('<span class="ui-count">7 items</span>');
    expect(collapsed).toMatch(
      /<button[^>]*aria-expanded="false"[^>]*aria-controls="[^"]+"[^>]*class="ui-btn">Show all 7<\/button>/u,
    );
    expect(collapsed).toContain('<div class="ui-section-foot">');
    // Five or fewer need no disclosure.
    const few = renderWithRouter(
      <AttentionPanel items={items.slice(0, 5)} collapseAfter={5} />,
    );
    expect(few.match(/<li /gu)).toHaveLength(5);
    expect(few).not.toContain("Show all");
  });

  it("tones a monitor alarm's chip as a failure, a long queue's as a wait", () => {
    expect(
      renderWithRouter(
        <AttentionPanel items={[{ ...attention("arcade"), kind: "alarm" }]} />,
      ),
    ).toContain(
      '<span class="ui-chip" data-kind="tag" data-sev="error">Alarm</span>',
    );
    expect(
      renderWithRouter(
        <AttentionPanel items={[{ ...attention("birmel"), kind: "queued" }]} />,
      ),
    ).toContain(
      '<span class="ui-chip" data-kind="tag" data-sev="warning">Queued</span>',
    );
  });

  it("tones every approval's chip as a wait", () => {
    expect(
      renderWithRouter(
        <AttentionPanel
          items={[
            { ...attention("arcade"), kind: "approval" },
            {
              ...attention("scout"),
              kind: "approval",
              target: { kind: "deployment", id: "other" },
            },
          ]}
        />,
      ),
    ).toContain(
      '<span class="ui-chip" data-kind="tag" data-sev="warning">Approval</span>',
    );
  });
});

describe("overview change keys", () => {
  it("marks the grid stale on any change, through the hub prefix", async () => {
    const client = new QueryClient();
    client.setQueryData(GRID_KEY, { groups: [], attention: [] });
    expect(client.getQueryState(GRID_KEY)?.isInvalidated).toBe(false);
    for (const queryKey of keysForChange({
      id: "a",
      domain: "snapshot",
      action: "snapshot.imported",
      entityId: "s",
    }))
      await client.invalidateQueries({ queryKey });
    expect(client.getQueryState(GRID_KEY)?.isInvalidated).toBe(true);
  });
});
