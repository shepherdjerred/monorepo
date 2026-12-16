import { afterEach, describe, expect, test } from "vitest";
import { render } from "vitest-browser-react";
import "@shepherdjerred/console-ui/styles/index.css";
import { Button } from "@shepherdjerred/console-ui/components/button.tsx";
import { DataTable } from "@shepherdjerred/console-ui/components/data/data-table.tsx";
import { FigureStrip } from "@shepherdjerred/console-ui/components/figure-strip.tsx";
import { HeaderBar } from "@shepherdjerred/console-ui/components/header-bar.tsx";
import { Tabs } from "@shepherdjerred/console-ui/components/tabs.tsx";
import {
  THEMES,
  VIEWPORTS,
  expectNoAxeViolations,
  expectNoHorizontalOverflow,
  setTheme,
  setViewport,
} from "@shepherdjerred/console-ui/testing/browser.ts";

function noop(): void {
  // Display-only fixture.
}

function Fixture(): React.JSX.Element {
  return (
    <>
      <HeaderBar
        title="Alerts"
        tabs={
          <Tabs
            label="Show"
            value="open"
            onChange={noop}
            options={[
              { value: "open", label: "Open", count: 3 },
              { value: "all", label: "All" },
            ]}
          />
        }
        meta="Snapshot generated 1m ago"
        actions={<Button>Refresh</Button>}
      />
      <main>
        <FigureStrip
          figures={[
            { label: "Open", value: 3 },
            { label: "Errors", value: 1, severity: "error" },
          ]}
        />
        <div className="ui-table-scroll">
          <table className="ui-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>State</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>api</td>
                <td>firing</td>
              </tr>
              <tr>
                <td>worker</td>
                <td>ok</td>
              </tr>
            </tbody>
            <tbody>
              <tr className="ui-table-group">
                <th scope="colgroup" colSpan={2}>
                  Resolved
                </th>
              </tr>
              <tr className="ui-table-group">
                <td colSpan={2}>Muted</td>
              </tr>
            </tbody>
          </table>
        </div>
      </main>
    </>
  );
}

function find(selector: string): Element {
  const element = document.querySelector(selector);
  if (element === null) throw new Error(`missing element: ${selector}`);
  return element;
}

afterEach(async () => {
  delete document.documentElement.dataset["theme"];
  await setViewport();
});

describe.each(THEMES)("console-ui in the %s theme", (theme) => {
  test("has no WCAG 2.2 AA axe violations", async () => {
    setTheme(theme);
    const screen = await render(<Fixture />);
    await expect
      .element(screen.getByRole("heading", { name: "Alerts" }))
      .toBeVisible();
    await expectNoAxeViolations();
  });
});

describe("console-ui computed styles", () => {
  test("uses the console dimensions", async () => {
    await render(<Fixture />);
    expect(find(".ui-header").getBoundingClientRect().height).toBe(48);
    expect(find(".ui-btn").getBoundingClientRect().height).toBe(28);
    expect(find(".ui-table thead th").getBoundingClientRect().height).toBe(30);
    expect(find(".ui-table tbody td").getBoundingClientRect().height).toBe(36);
  });

  test("keeps a sortable head at 30px", async () => {
    await render(
      <DataTable
        caption="Sites"
        rows={[{ site: "scout", views: 3 }]}
        rowKey={(row) => row.site}
        columns={[
          {
            key: "site",
            header: "Site",
            render: (row) => row.site,
            sortValue: (row) => row.site,
          },
          {
            key: "views",
            header: "Views",
            align: "right",
            render: (row) => String(row.views),
            sortValue: (row) => row.views,
          },
        ]}
      />,
    );
    expect(document.querySelector(".ui-sort")).not.toBeNull();
    const heights = [...document.querySelectorAll(".ui-table thead th")].map(
      (cell) => cell.getBoundingClientRect().height,
    );
    expect(heights).toEqual([30, 30]);
    expect(find(".ui-table tbody td").getBoundingClientRect().height).toBe(36);
  });

  test("draws group rows at 32px whether the heading is a th or a td", async () => {
    await render(<Fixture />);
    const heights = [...document.querySelectorAll(".ui-table-group > *")].map(
      (cell) => cell.getBoundingClientRect().height,
    );
    expect(heights).toEqual([32, 32]);
  });

  test("never uppercases headers", async () => {
    await render(<Fixture />);
    for (const selector of [".ui-header-title", ".ui-table thead th"]) {
      expect(getComputedStyle(find(selector)).textTransform).not.toBe(
        "uppercase",
      );
    }
  });

  test("does not overflow horizontally at 375px", async () => {
    await setViewport(VIEWPORTS.mobile);
    await render(<Fixture />);
    expectNoHorizontalOverflow();
  });
});
