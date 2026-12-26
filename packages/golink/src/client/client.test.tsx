import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { createThemeStore } from "@shepherdjerred/console-ui";
import type { LinkItem } from "#shared/contract.ts";
import { DeleteConfirmDialog } from "./link-dialogs.tsx";
import { LinksSection, summaryFigures } from "./links-card.tsx";
import { Loaded } from "@shepherdjerred/loaded";
import { LinksTable } from "./links-table.tsx";
import { buildGolinkPaletteSections, GolinkShell } from "./shell.tsx";

const noop = (): void => undefined;

const LINKS: readonly LinkItem[] = [
  {
    short: "docs",
    targetUrl: "https://docs.example.com/guide",
    kind: "manual",
    clicks: 12,
    lastClickedAt: null,
  },
  {
    short: "grafana",
    targetUrl: "https://grafana.example.com/d/home",
    kind: "manual",
    shadows: {
      kind: "ingress",
      targetUrl: "https://grafana.tailnet.example/",
    },
  },
  {
    short: "argocd",
    targetUrl: "https://argocd.tailnet.example/",
    kind: "ingress",
    detail: "Tailscale cluster ingress",
  },
  {
    short: "wiki",
    targetUrl: "https://wiki.example.com/",
    kind: "site",
  },
];

function renderTable(
  writesEnabled: boolean,
  items = LINKS,
  totalCount = items.length,
): string {
  return renderToStaticMarkup(
    <LinksTable
      items={items}
      totalCount={totalCount}
      writesEnabled={writesEnabled}
      deletingShort={null}
      onEdit={noop}
      onOverride={noop}
      onDelete={noop}
    />,
  );
}

describe("LinksTable", () => {
  test("renders one body row per link with its source label and data-key", () => {
    const html = renderTable(true);
    const body = html.slice(html.indexOf("<tbody>"));
    expect(body.match(/<tr\b/gu)).toHaveLength(LINKS.length);
    expect(body).toContain('data-key="docs"');
    expect(body).toContain("go/docs");
    expect(body).toContain("Manual</span>");
    expect(body).toContain("Tailnet Ingress</span>");
    expect(body).toContain("Platform Site</span>");
  });

  test("names the shadowed destination and truncates with a title", () => {
    const html = renderTable(true);
    expect(html).toContain("Overrides Tailnet Ingress:");
    expect(html).toContain('title="https://docs.example.com/guide"');
  });

  test("labels the copy button for assistive technology", () => {
    expect(renderTable(true)).toContain('aria-label="Copy go/docs URL"');
  });

  test("offers Edit and Delete on manual links, Override on dynamic ones", () => {
    const html = renderTable(true);
    expect(html).toContain('aria-label="Edit go/docs"');
    expect(html).toContain('aria-label="Delete go/docs"');
    expect(html).toContain('aria-label="Override go/argocd"');
    expect(html).not.toContain('aria-label="Delete go/argocd"');
  });

  test("shows no actions in read-only mode", () => {
    const html = renderTable(false);
    expect(html).not.toContain(">Edit<");
    expect(html).not.toContain(">Delete<");
    expect(html).not.toContain(">Override<");
    expect(html).toContain("Read-only");
  });

  test("renders an empty state for a filter and for an empty directory", () => {
    const filtered = renderTable(true, [], LINKS.length);
    expect(filtered).toContain('data-kind="empty"');
    expect(filtered).toContain("No shortlinks match the current filter.");
    expect(renderTable(true, [], 0)).toContain("No shortlinks yet.");
  });

  test("renders a sortable DataTable with export controls and phone labels", () => {
    const html = renderTable(true);
    expect(html).toContain('class="ui-table"');
    expect(html).toContain("data-stack");
    expect(html).toContain('aria-sort="none"');
    expect(html).toContain("Copy CSV");
    expect(html).toContain("Copy JSON");
    for (const label of ["Destination", "Source", "Clicks", "Last clicked"]) {
      expect(html).toContain(`data-label="${label}"`);
    }
  });

  test("shows the source as a chip titled with its detail", () => {
    expect(renderTable(true)).toMatch(
      /<span class="ui-chip" data-kind="tag" title="Tailscale cluster ingress"><svg[^>]*>(?:(?!<\/span>)[\s\S])*Tailnet Ingress<\/span>/u,
    );
  });
});

const COUNTS = { all: 67, manual: 4, ingress: 36, site: 25, alias: 2 };

describe("GolinkShell", () => {
  const theme = createThemeStore("golink-theme", {
    storage: () => ({ getItem: () => null, setItem: noop, removeItem: noop }),
    darkQuery: { matches: false, addEventListener: noop },
    root: { dataset: {} },
    onStorage: noop,
  });
  const html = renderToStaticMarkup(
    <GolinkShell
      counts={COUNTS}
      shortcutCount={7}
      kindFilter="ingress"
      onKindFilterChange={noop}
      theme={theme}
    >
      <main id="main" />
    </GolinkShell>,
  );

  test("lists every source with its count; only the selected one is current", () => {
    for (const [label, count] of [
      ["All", "67"],
      ["Manual", "4"],
      ["Tailnet", "36"],
      ["Public sites", "25"],
      ["Auto-aliases", "2"],
    ] as const) {
      expect(html).toContain(
        `<span class="ui-nav-text">${label}</span><span class="ui-nav-count">${count}</span>`,
      );
    }
    expect(html).toMatch(
      /aria-current="page"[^>]*>(?:(?!<\/a>)[\s\S])*Tailnet</u,
    );
    expect(html.match(/aria-current="page"/gu)?.length).toBeGreaterThan(0);
  });

  test("links to the shortcut reference with its count", () => {
    expect(html).toMatch(
      /<span class="ui-nav-text">Shortcuts<\/span><span class="ui-nav-count">7<\/span>/u,
    );
  });

  test("shows Go links as the current app and a theme row", () => {
    expect(html).toContain("Go links");
    expect(html).toContain('aria-label="Theme: system. Switch to light."');
  });

  test("builds local palette sections with shortlinks, actions, and source filters", () => {
    const sections = buildGolinkPaletteSections({
      links: LINKS,
      writesEnabled: true,
      onKindFilterChange: noop,
      onNewLink: noop,
    });
    expect(sections.map((section) => section.heading)).toEqual([
      "Shortlinks",
      "Actions",
      "Filter sources",
    ]);
    const shortlinkItems = sections[0]?.items ?? [];
    expect(shortlinkItems).toHaveLength(LINKS.length);
    expect(shortlinkItems[0]).toMatchObject({
      id: "golink:link:docs",
      label: "go/docs",
      detail: "https://docs.example.com/guide",
      href: "/docs",
    });
    expect(sections[1]?.items[0]).toMatchObject({
      id: "golink:action:new",
      label: "New link",
      hint: "c",
    });
  });

  test("omits New link action from palette when writes are disabled", () => {
    const sections = buildGolinkPaletteSections({
      links: LINKS,
      writesEnabled: false,
      onKindFilterChange: noop,
      onNewLink: noop,
    });
    expect(sections.map((section) => section.heading)).toEqual([
      "Shortlinks",
      "Filter sources",
    ]);
  });
});

describe("LinksSection", () => {
  const props = {
    writesEnabled: true,
    deletingShort: null,
    onRetry: noop,
    onEdit: noop,
    onOverride: noop,
    onDelete: noop,
  };

  test("is a titled section holding the table", () => {
    const html = renderToStaticMarkup(
      <LinksSection
        {...props}
        directory={Loaded.done({ items: LINKS, totalCount: LINKS.length })}
      />,
    );
    expect(html).toMatch(/^<section class="ui-section" id="links"/u);
    expect(html).toContain("<table");
  });

  test("shows a load error with a retry button in place of the table", () => {
    const failed = renderToStaticMarkup(
      <LinksSection
        {...props}
        directory={Loaded.failed(
          new Error("Unable to load shortlink directory."),
        )}
      />,
    );
    expect(failed).toContain('role="alert"');
    expect(failed).toContain("Unable to load shortlink directory.");
    expect(failed).toContain(">Retry</button>");
    expect(failed).not.toContain("<table");
  });
});

describe("summaryFigures", () => {
  test("counts links by source and sums clicks", () => {
    expect(summaryFigures(COUNTS, LINKS, true)).toEqual([
      { label: "Links", value: "67" },
      { label: "Manual", value: "4" },
      { label: "Tailnet", value: "36" },
      { label: "Public sites", value: "25" },
      { label: "Clicks", value: "12" },
    ]);
  });

  test("shows dashes until the directory loads", () => {
    expect(
      summaryFigures(COUNTS, [], false).every((item) => item.value === "—"),
    ).toBe(true);
  });
});

describe("DeleteConfirmDialog", () => {
  test("stays closed until a link is chosen", () => {
    expect(
      renderToStaticMarkup(
        <DeleteConfirmDialog
          item={null}
          isDeleting={false}
          onConfirm={noop}
          onClose={noop}
        />,
      ),
    ).toBe("");
  });
});
