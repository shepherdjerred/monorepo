import { ActivityIcon, HouseIcon, ServerIcon } from "lucide-react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import "@shepherdjerred/console-ui/styles/index.css";
import { Button } from "@shepherdjerred/console-ui/components/button.tsx";
import { createCommandPaletteStore } from "@shepherdjerred/console-ui/components/command-palette.tsx";
import { HeaderBar } from "@shepherdjerred/console-ui/components/header-bar.tsx";
import { LogStreamViewer } from "@shepherdjerred/console-ui/components/observability/log-stream-viewer.tsx";
import { MetricChart } from "@shepherdjerred/console-ui/components/observability/metric-chart.tsx";
import { TraceWaterfall } from "@shepherdjerred/console-ui/components/observability/trace-waterfall.tsx";
import {
  ConsoleCommandPalette,
  type FederatedSearchFetcher,
} from "@shepherdjerred/console-ui/components/palette/console-palette.tsx";
import {
  ConsoleShell,
  SIDEBAR_COLLAPSED_STORAGE_KEY,
} from "@shepherdjerred/console-ui/components/shell/console-shell.tsx";
import { hiddenConsoles } from "@shepherdjerred/console-ui/components/shell/hidden-consoles.ts";
import { parseReturnContext } from "@shepherdjerred/console-ui/components/shell/return-context.tsx";
import { SidebarGroup } from "@shepherdjerred/console-ui/components/shell/sidebar.tsx";
import { SidebarItem } from "@shepherdjerred/console-ui/components/shell/sidebar-item.tsx";
import { createThemeStore } from "@shepherdjerred/console-ui/theme.ts";
import {
  THEMES,
  VIEWPORTS,
  expectNoAxeViolations,
  expectNoHorizontalOverflow,
  setTheme,
  setViewport,
} from "@shepherdjerred/console-ui/testing/browser.ts";

function renderDemoNav(close?: () => void): React.JSX.Element {
  return (
    <SidebarGroup label="Ops">
      <SidebarItem
        href="#home"
        label="Home"
        icon={HouseIcon}
        current
        renderLink={(props) => (
          <a
            href={props.href}
            className={props.className}
            aria-current={props["aria-current"]}
            onClick={close}
          >
            {props.children}
          </a>
        )}
      />
      <SidebarItem
        href="#investigate"
        label="Investigate"
        icon={ActivityIcon}
        count={2}
        renderLink={(props) => (
          <a href={props.href} className={props.className} onClick={close}>
            {props.children}
          </a>
        )}
      />
      <SidebarItem
        href="#services"
        label="Services"
        icon={ServerIcon}
        count={42}
        renderLink={(props) => (
          <a href={props.href} className={props.className} onClick={close}>
            {props.children}
          </a>
        )}
      />
    </SidebarGroup>
  );
}

function ShellDemo({
  fetchSearch,
}: {
  readonly fetchSearch?: FederatedSearchFetcher;
}): React.JSX.Element {
  const theme = createThemeStore();
  const paletteStore = createCommandPaletteStore(null);

  return (
    <>
      <ConsoleShell
        app={{ label: "Hub", mark: "H" }}
        currentAppId="hub"
        theme={theme}
        palette={{ store: paletteStore, label: "Search platform" }}
        railStatus={{
          hub: { tone: "error", count: 2, label: "2 firing alerts" },
          delivery: { tone: "warning", count: 1, label: "1 pending approval" },
        }}
        nav={renderDemoNav}
      >
        <main id="main">
          <HeaderBar
            title="Investigate"
            returnContext={{
              fromId: "tracker",
              label: "Tracker",
              href: "https://tracker.tailnet-1a49.ts.net/issues/AI-1698",
            }}
            meta="Last 6h"
            actions={<Button variant="primary">Refresh</Button>}
          />
          <MetricChart
            label="Loki sink error rate"
            unit="rate"
            themeStore={theme}
            series={[
              {
                name: "loki-errors",
                points: [
                  [1_700_000_000, 0.2],
                  [1_700_000_300, 1.4],
                  [1_700_000_600, 3.8],
                  [1_700_000_900, 2.1],
                ],
              },
            ]}
          />
          <LogStreamViewer
            entries={[
              {
                id: "l1",
                timestampMs: 1_700_000_900_000,
                severity: "error",
                service: "event-exporter",
                message: "connection refused loki-gateway.loki:3100",
                labels: { namespace: "prometheus" },
                fields: { attempt: 3 },
              },
              {
                id: "l2",
                timestampMs: 1_700_000_800_000,
                severity: "info",
                service: "delivery",
                message: "catalog reconciled at pipeline #26452",
                labels: { namespace: "delivery" },
              },
            ]}
          />
          <TraceWaterfall
            totalDurationMs={142}
            spans={[
              {
                spanId: "s1",
                parentSpanId: null,
                name: "GET /api/v1/investigate/logs",
                service: "alert-dashboard",
                depth: 0,
                offsetMs: 0,
                durationMs: 142,
                status: "ok",
                attributes: { "http.status_code": 200 },
              },
              {
                spanId: "s2",
                parentSpanId: "s1",
                name: "loki.queryRange",
                service: "loki-gateway",
                depth: 1,
                offsetMs: 24,
                durationMs: 96,
                status: "error",
                statusMessage: "dial tcp connection refused",
              },
            ]}
          />
        </main>
      </ConsoleShell>
      <ConsoleCommandPalette
        store={paletteStore}
        currentAppId="hub"
        theme={theme}
        {...(fetchSearch === undefined ? {} : { fetchSearch })}
      />
    </>
  );
}

afterEach(async () => {
  hiddenConsoles.set([]);
  delete document.documentElement.dataset["theme"];
  globalThis.localStorage.removeItem(SIDEBAR_COLLAPSED_STORAGE_KEY);
  globalThis.localStorage.removeItem("ops-theme");
  await setViewport();
});

describe.each(THEMES)("Option A shell in the %s theme", (theme) => {
  test("passes WCAG 2.2 AA and has zero horizontal overflow on desktop", async () => {
    setTheme(theme);
    await setViewport(VIEWPORTS.desktop);
    const screen = await render(<ShellDemo />);
    await expect
      .element(screen.getByRole("navigation", { name: "Platform consoles" }))
      .toBeVisible();
    expectNoHorizontalOverflow();
    await expectNoAxeViolations();
  });

  test("passes WCAG 2.2 AA and has zero horizontal overflow on mobile", async () => {
    setTheme(theme);
    await setViewport(VIEWPORTS.mobile);
    const screen = await render(<ShellDemo />);
    await expect
      .element(screen.getByRole("button", { name: "Open navigation" }))
      .toBeVisible();
    expectNoHorizontalOverflow();
    await expectNoAxeViolations();
  });
});

describe("Option A shell interactions", () => {
  test("collapses and expands the 212px sidebar via button and [ shortcut and persists", async () => {
    await setViewport(VIEWPORTS.desktop);
    const screen = await render(<ShellDemo />);
    const rail = document.querySelector<HTMLElement>(".ui-rail");
    const side = document.querySelector<HTMLElement>(".ui-side");
    const shell = document.querySelector<HTMLElement>(".ui-shell");
    expect(rail?.getBoundingClientRect().width).toBe(48);
    expect(side?.getBoundingClientRect().width).toBe(212);
    expect(shell?.dataset["sidebarCollapsed"]).toBeUndefined();

    await screen.getByRole("button", { name: "Collapse sidebar" }).click();
    expect(shell?.dataset["sidebarCollapsed"]).toBe("true");
    expect(globalThis.localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY)).toBe(
      "true",
    );

    globalThis.dispatchEvent(new KeyboardEvent("keydown", { key: "[" }));
    await expect
      .element(screen.getByRole("button", { name: "Collapse sidebar" }))
      .toBeVisible();
    expect(shell?.dataset["sidebarCollapsed"]).toBeUndefined();
    expect(globalThis.localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY)).toBe(
      "false",
    );
  });

  test("opens the All-consoles popover grouped into Consoles, Personal, Tools, and All 42 Services", async () => {
    await setViewport(VIEWPORTS.desktop);
    const screen = await render(<ShellDemo />);
    await screen.getByRole("button", { name: "All 15 consoles" }).click();
    await expect.element(screen.getByText("Consoles (15)")).toBeVisible();
    await expect.element(screen.getByText("Personal (2)")).toBeVisible();
    await expect.element(screen.getByText("Tools (8)")).toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "All 42 Services" }))
      .toBeVisible();
    const popup = screen.getByRole("dialog", {
      name: "All platform consoles and tools",
      exact: true,
    });
    await expect.element(popup).toBeVisible();
    // A visible popup can still be fading in when axe samples its contrast.
    await expect
      .poll(() => getComputedStyle(popup.element()).opacity, { timeout: 3000 })
      .toBe("1");
    await expectNoAxeViolations();
  });

  test("leaves a hidden console out of the rail popover, drawer and palette only", async () => {
    await setViewport(VIEWPORTS.desktop);
    const screen = await render(<ShellDemo />);
    await screen.getByRole("button", { name: "All 15 consoles" }).click();
    await expect
      .element(screen.getByRole("link", { name: "Agents" }))
      .toBeVisible();

    // The answer arrives while the popover is open.
    hiddenConsoles.set(["agents"]);
    await expect.element(screen.getByText("Consoles (14)")).toBeVisible();
    expect(screen.getByRole("link", { name: "Agents" }).elements()).toEqual([]);
    await userEvent.keyboard("{Escape}");

    await screen
      .getByRole("button", { name: "Search platform" })
      .first()
      .click();
    await screen
      .getByRole("combobox", { name: "Search platform and commands" })
      .fill("agents");
    // Hub's own Agents page stays; the standalone console does not.
    await expect
      .element(screen.getByRole("option", { name: /Hub · Agents/u }))
      .toBeVisible();
    expect(
      document.querySelector('a[href^="https://agents.tailnet-1a49.ts.net"]'),
    ).toBeNull();

    // Return links from the hidden console still resolve.
    expect(
      parseReturnContext("?from=agents&returnTo=%2Fa%2Fone"),
    ).toMatchObject({
      label: "Agents",
      href: "https://agents.tailnet-1a49.ts.net/a/one",
    });
  });

  test("counts only the listed consoles in the mobile drawer", async () => {
    hiddenConsoles.set(["agents"]);
    await setViewport(VIEWPORTS.mobile);
    const screen = await render(<ShellDemo />);
    await screen.getByRole("button", { name: "Open navigation" }).click();
    await screen.getByRole("button", { name: "All consoles (14)" }).click();
    await expect
      .element(screen.getByText("Consoles (14)", { exact: true }))
      .toBeVisible();
    expect(screen.getByRole("link", { name: "Agents" }).elements()).toEqual([]);
  });

  test("opens the mobile unified drawer with pinned console strip and All switcher", async () => {
    await setViewport(VIEWPORTS.mobile);
    const screen = await render(<ShellDemo />);
    await screen.getByRole("button", { name: "Open navigation" }).click();
    await expect
      .element(screen.getByRole("region", { name: "Pinned consoles" }))
      .toBeVisible();
    await screen.getByRole("button", { name: "All consoles (15)" }).click();
    await expect.element(screen.getByText("Personal (2)")).toBeVisible();
    await expectNoAxeViolations();
  });

  test("opens ConsoleCommandPalette, runs federated search, and degrades cleanly on error", async () => {
    await setViewport(VIEWPORTS.desktop);
    const fetchSearch = vi
      .fn<FederatedSearchFetcher>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce([
        {
          id: "AI-1698",
          category: "Tracker",
          label: "AI-1698 · Fix event-exporter Loki port",
          detail: "P1 · Triage",
          href: "https://tracker.tailnet-1a49.ts.net/issues/AI-1698",
          icon: "list-todo",
        },
      ]);
    const screen = await render(<ShellDemo fetchSearch={fetchSearch} />);
    await screen
      .getByRole("button", { name: "Search platform" })
      .first()
      .click();
    const input = screen.getByRole("combobox", {
      name: "Search platform and commands",
    });
    await expect.element(input).toBeVisible();
    await input.fill("loki");
    await expect
      .element(screen.getByText("Hub search unavailable"))
      .toBeVisible();

    await input.fill("AI-1698");
    await expect
      .element(screen.getByText("AI-1698 · Fix event-exporter Loki port"))
      .toBeVisible();
  });

  test("filters and expands logs in LogStreamViewer and selects spans in TraceWaterfall", async () => {
    await setViewport(VIEWPORTS.desktop);
    const screen = await render(<ShellDemo />);
    await screen
      .getByRole("button", { name: /service=event-exporter/ })
      .click();
    await expect
      .element(screen.getByText(/connection refused loki-gateway/))
      .toBeVisible();
    await screen
      .getByRole("button", { name: /connection refused loki-gateway/ })
      .click();
    await expect.element(screen.getByText(/"attempt": 3/)).toBeVisible();

    await screen.getByRole("button", { name: /loki\.queryRange/ }).click();
    await expect
      .element(screen.getByText("dial tcp connection refused"))
      .toBeVisible();
  });
});
