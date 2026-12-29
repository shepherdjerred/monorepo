import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  CHART_LEGEND_SELECTOR,
  chromeOnly,
  chromeTables,
  firstFamily,
  layoutFailures,
  type PageMeasure,
} from "./checks.ts";
import { contactSheetHtml } from "./contact-sheet.ts";
import { frameableHeaders, withoutFrameAncestors } from "./proxy.ts";
import { CONSOLES } from "./consoles.ts";
import {
  AUDIT_PORT_COUNT,
  AUDIT_PORT_START,
  allocateLoopbackPort,
  isHealthResponse,
} from "./ports.ts";
import { SERVERS } from "./servers.ts";
import { serveStaticClient } from "./static-client.ts";
import { CONSOLE_IDS } from "./views.ts";

const conforming: PageMeasure = {
  workspace: false,
  headings: [{ text: "Alerts", inHeaderBar: true, fontSize: "15px" }],
  bodyFamily: '"Inter Variable", system-ui, sans-serif',
  bodySize: "13px",
  tables: [
    {
      name: '"Alerts"',
      uiTable: true,
      stacked: false,
      headHeights: [30, 30],
      rows: [
        { height: 32, kind: "group" },
        { height: 36, kind: "row" },
        { height: 54, kind: "wrap" },
        { height: 120, kind: "empty" },
      ],
    },
  ],
  sidebars: [212],
  scrollWidth: 1280,
  clientWidth: 1280,
};

describe("layoutFailures", () => {
  test("passes a page in the shared look at both widths", () => {
    expect(layoutFailures(conforming, 1280)).toEqual([]);
    expect(
      layoutFailures(
        { ...conforming, sidebars: [], scrollWidth: 375, clientWidth: 375 },
        375,
      ),
    ).toEqual([]);
  });

  test("names every check a page fails", () => {
    const page: PageMeasure = {
      workspace: false,
      headings: [
        { text: "Alerts", inHeaderBar: false, fontSize: "24px" },
        { text: "Open", inHeaderBar: true, fontSize: "15px" },
      ],
      bodyFamily: "Georgia, serif",
      bodySize: "14px",
      tables: [
        {
          name: "table 1",
          uiTable: false,
          stacked: false,
          headHeights: [40],
          rows: [
            { height: 36, kind: "row" },
            { height: 44, kind: "row" },
            { height: 30, kind: "wrap" },
            { height: 36, kind: "group" },
          ],
        },
      ],
      sidebars: [240],
      scrollWidth: 1400,
      clientWidth: 1280,
    };
    expect(layoutFailures(page, 1280)).toEqual([
      'expected exactly one h1, found 2: "Alerts", "Open"',
      "body font is Georgia, serif, not Inter",
      "body text is 14px, not 13px",
      "table 1 is not a ui-table",
      "table 1 head is 40px, not 30px",
      "table 1 has 1 of 2 rows at 44px, not 36px",
      "table 1 has 1 of 1 rows at 30px, not at least 36px",
      "table 1 has 1 of 1 group rows at 36px, not 32px",
      "sidebar is 240px, not 212px",
      "page scrolls sideways: 1400px content in 1280px",
    ]);
  });

  test("checks the one heading's place and size", () => {
    expect(
      layoutFailures(
        {
          ...conforming,
          headings: [{ text: "Alerts", inHeaderBar: false, fontSize: "20px" }],
        },
        1280,
      ),
    ).toEqual([
      'h1 "Alerts" is not inside the header bar',
      'h1 "Alerts" is 20px, not 15px',
    ]);
  });

  test("skips row heights for a stacked phone table", () => {
    const [table] = conforming.tables;
    if (table === undefined) throw new Error("fixture has a table");
    expect(
      layoutFailures(
        {
          ...conforming,
          tables: [
            {
              ...table,
              stacked: true,
              headHeights: [1],
              rows: [{ height: 180, kind: "row" }],
            },
          ],
        },
        375,
      ),
    ).toEqual([]);
  });

  test("lets a workspace page hold its h1 outside a header bar, with no sidebar", () => {
    const [heading] = conforming.headings;
    if (heading === undefined) throw new Error("fixture has a heading");
    const canvas: PageMeasure = {
      ...conforming,
      workspace: true,
      headings: [{ ...heading, inHeaderBar: false }],
      sidebars: [],
    };
    expect(layoutFailures(canvas, 1280)).toEqual([]);
    expect(layoutFailures({ ...canvas, workspace: false }, 1280)).toEqual([
      'h1 "Alerts" is not inside the header bar',
      "expected one sidebar, found 0",
    ]);
  });

  test("still holds a workspace page to one 15px h1, type, tables and overflow", () => {
    const [heading] = conforming.headings;
    const [table] = conforming.tables;
    if (heading === undefined || table === undefined) {
      throw new Error("fixture has a heading and a table");
    }
    expect(
      layoutFailures(
        {
          ...conforming,
          workspace: true,
          headings: [{ ...heading, inHeaderBar: false, fontSize: "14px" }],
          bodySize: "14px",
          tables: [{ ...table, uiTable: false }],
          sidebars: [],
          scrollWidth: 1300,
        },
        1280,
      ),
    ).toEqual([
      'h1 "Alerts" is 14px, not 15px',
      "body text is 14px, not 13px",
      '"Alerts" is not a ui-table',
      "page scrolls sideways: 1300px content in 1280px",
    ]);
    expect(
      layoutFailures({ ...conforming, workspace: true, headings: [] }, 1280),
    ).toEqual(["expected exactly one h1, found 0"]);
  });

  test("requires the sidebar only on desktop", () => {
    expect(layoutFailures({ ...conforming, sidebars: [] }, 1280)).toEqual([
      "expected one sidebar, found 0",
    ]);
  });
});

type FakeElement = {
  readonly name: string;
  readonly closest: (selector: string) => string | null;
};

function fakeElement(
  name: string,
  insideUserContent: boolean,
  insideChartLegend = false,
): FakeElement {
  return {
    name,
    closest: (selector) => {
      if (insideUserContent && selector === "[data-user-content]") {
        return "artifact";
      }
      if (insideChartLegend && selector === CHART_LEGEND_SELECTOR) {
        return "u-legend";
      }
      return null;
    },
  };
}

describe("chromeOnly", () => {
  test("drops headings and tables inside data-user-content", () => {
    const kept = chromeOnly([
      fakeElement("header h1", false),
      fakeElement("artifact h1", true),
      fakeElement("console table", false),
      fakeElement("artifact table", true),
    ]);
    expect(kept.map((item) => item.name)).toEqual([
      "header h1",
      "console table",
    ]);
  });
});

describe("chromeTables", () => {
  test("drops user-content tables and uPlot chart legend tables", () => {
    const kept = chromeTables([
      fakeElement("console table", false, false),
      fakeElement("artifact table", true, false),
      fakeElement("uPlot legend", false, true),
    ]);
    expect(kept.map((item) => item.name)).toEqual(["console table"]);
  });
});

test("firstFamily unquotes the first family", () => {
  expect(firstFamily('"Inter Variable", sans-serif')).toBe("Inter Variable");
  expect(firstFamily("Inter")).toBe("Inter");
});

describe("framing proxy", () => {
  test("keeps the rest of a policy and drops frame-ancestors", () => {
    expect(
      withoutFrameAncestors("default-src 'self'; frame-ancestors 'none'"),
    ).toBe("default-src 'self'");
    expect(withoutFrameAncestors("frame-ancestors 'self'")).toBeNull();
  });

  test("drops only the frame-blocking response headers", () => {
    const headers = frameableHeaders(
      new Headers({
        "x-frame-options": "SAMEORIGIN",
        "content-security-policy": "frame-ancestors 'self'",
        "content-type": "text/html",
        "referrer-policy": "no-referrer",
      }),
    );
    expect(Object.fromEntries(headers)).toEqual({
      "content-type": "text/html",
      "referrer-policy": "no-referrer",
    });
  });
});

describe("console registry", () => {
  test("serves each console's package once", () => {
    const directories = SERVERS.map((server) => server.directory);
    expect(new Set(directories).size).toBe(directories.length);
  });

  test("lists each console once, on a server that exists", () => {
    expect(CONSOLES.map((console) => console.id)).toEqual([...CONSOLE_IDS]);
    const servers = new Set(SERVERS.map((server) => server.id));
    expect(
      CONSOLES.filter((console) => !servers.has(console.server)).map(
        (console) => console.id,
      ),
    ).toEqual([]);
  });
});

describe("contactSheetHtml", () => {
  test("shows each view's failures and escapes them", () => {
    const html = contactSheetHtml([
      {
        target: { id: "hub", name: "Hub", error: "exited <1>" },
        cells: {
          light: [
            {
              image: "hub/list-light-1280.png",
              result: {
                console: "hub",
                view: "list",
                theme: "light",
                width: 1280,
                failures: ["table 1 is not a ui-table"],
              },
            },
          ],
          dark: [],
        },
        results: [
          {
            console: "hub",
            view: "list",
            theme: "light",
            width: 1280,
            failures: ["table 1 is not a ui-table"],
          },
          {
            console: "hub",
            view: "list",
            theme: "dark",
            width: 1280,
            failures: [],
          },
        ],
      },
    ]);
    expect(html).toContain("Could not start: exited &lt;1&gt;");
    expect(html).toContain("<li>table 1 is not a ui-table</li>");
    expect(html).toContain('src="hub/list-light-1280.png"');
    expect(html).toContain("No screenshot");
    expect(html).toContain(
      '<tr><th scope="row">Hub</th><td>did not start</td><td>list light 1280px</td></tr>',
    );
  });
});

describe("fixture port allocation and readiness", () => {
  test("allocates distinct loopback ports below the Linux/macOS ephemeral range", () => {
    const reserved = new Set<number>();
    const ports = Array.from({ length: 32 }, () =>
      allocateLoopbackPort(reserved, () => true),
    );
    expect(new Set(ports).size).toBe(32);
    for (const port of ports) {
      expect(port).toBeGreaterThanOrEqual(AUDIT_PORT_START);
      expect(port).toBeLessThan(AUDIT_PORT_START + AUDIT_PORT_COUNT);
      expect(port).toBeLessThan(32_768);
    }
  });

  test("rejects HTML SPA fallbacks as health responses", () => {
    expect(
      isHealthResponse(
        new Response("<!doctype html><html></html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
      ),
    ).toBe(false);
    expect(
      isHealthResponse(
        new Response('{"status":"ok"}', {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    ).toBe(true);
    expect(isHealthResponse(new Response("ok", { status: 200 }))).toBe(true);
    expect(isHealthResponse(new Response("err", { status: 503 }))).toBe(false);
  });

  test("serveStaticClient answers 404 on /healthz and /readyz", async () => {
    const upstream = serveStaticClient("packages/charts");
    try {
      const [healthz, readyz] = await Promise.all([
        fetch(`${upstream.origin}/healthz`),
        fetch(`${upstream.origin}/readyz`),
      ]);
      expect(healthz.status).toBe(404);
      expect(readyz.status).toBe(404);
    } finally {
      await upstream.stop();
    }
  });

  test("serveStaticClient substitutes index.html placeholders on / and /index.html", async () => {
    const tempDir = path.join(
      os.tmpdir(),
      `console-audit-static-${crypto.randomUUID()}`,
    );
    const indexPath = path.join(tempDir, "dist/client/index.html");
    await Bun.write(
      indexPath,
      '<!doctype html><meta name="ci-cache-release" content="__CI_CACHE_RELEASE__" />',
    );
    const upstream = serveStaticClient(tempDir, {
      __CI_CACHE_RELEASE__: "console-audit",
    });
    try {
      const [rootResponse, indexResponse] = await Promise.all([
        fetch(`${upstream.origin}/`),
        fetch(`${upstream.origin}/index.html`),
      ]);
      for (const response of [rootResponse, indexResponse]) {
        expect(response.status).toBe(200);
        const body = await response.text();
        expect(body).toContain('content="console-audit"');
        expect(body).not.toContain("__CI_CACHE_RELEASE__");
      }
    } finally {
      await upstream.stop();
      await Bun.file(indexPath).delete();
    }
  });
});
