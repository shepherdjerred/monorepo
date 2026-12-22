import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  checkConformance,
  scanIndexHtml,
  scanModule,
  scanPlatformShellAdoption,
  scanStylesheet,
  scanThemeBootstrapHtml,
} from "@shepherdjerred/console-ui/testing/conformance.ts";
import { THEME_BOOTSTRAP_INLINE_SCRIPT } from "@shepherdjerred/console-ui/theme.ts";

describe("scanStylesheet", () => {
  test("counts colour literals, token redefinitions and stray fonts", () => {
    const found = scanStylesheet(`
      :root { --ui-bg: #fff; --app-tint: rgb(0 0 0 / 0.1); }
      .app-title { font-family: Georgia, serif; color: white; }
      .app-mono { font: 12px var(--ui-font-mono); background: var(--ui-panel); }
      .app-serif { font-family: var(--ui-font-serif); }
      .app-display { font-family: var(--ui-font-display); }
      .app-quote::before { content: "#abc"; }
    `);
    expect(Object.fromEntries(found)).toEqual({
      "colour-literal": 3,
      "token-redefinition": 1,
      "font-family": 1,
    });
  });

  test("flags rules whose subject is a shared class, not ones scoped by it", () => {
    const found = scanStylesheet(`
      .ui-nav-item { height: 26px; }
      .app .ui-table tbody th, .ui-header:not(.app-x) { padding: 0; }
      .ui-table .app-cell, .app:has(.ui-btn) { padding: 0; }
      @media (width <= 600px) { .ui-header { flex-wrap: wrap; } }
    `);
    expect(found.get("shared-class-patch")).toBe(4);
  });

  test("flags local copies of shared pieces", () => {
    const found = scanStylesheet(`
      .topbar, .nav-drawer { display: flex; }
      .er-dialog-head, .mail-banner, .fd-picker, .er-empty-state { gap: 0; }
      .ch-mobile-bar .button { gap: 0; }
      .app-dialogue, .statement, .ui-banner { gap: 0; }
    `);
    expect(found.get("local-copy")).toBe(8);
  });

  test("ignores keyframe steps and at-rule preludes", () => {
    const found = scanStylesheet(`
      @keyframes pulse { from { opacity: 0; } to { opacity: 1; } }
      @layer ui.app { .app-x { color: var(--ui-ink); } }
    `);
    expect(found.size).toBe(0);
  });

  test("flags bare element selectors in unlayered CSS", () => {
    const found = scanStylesheet(`
      a { color: var(--ui-ink); }
      a:hover, button, h1 + p, .app-list li { margin: 0; }
      * { box-sizing: border-box; }
      html, body { margin: 0; }
      :root { font-size: 14px; }
      @media (width <= 600px) { input { padding: 0; } }
    `);
    // a, a:hover, button, p, li, *, html, body, :root with a real property, input
    expect(found.get("bare-element-selector")).toBe(10);
  });

  test("allows qualified selectors, tokens, layered and nested elements", () => {
    const found = scanStylesheet(`
      :root { --app-gap: 4px; --app-tint: var(--ui-ink); }
      .app-link, a.app-link, a[href], #app a#x, .app-x::before, :where(.app-y) { margin: 0; }
      .app-card { a { color: var(--ui-ink); } & button { margin: 0; } }
      @layer ui.app {
        :root { font-size: 14px; }
        a, button, h1, input, * , html, body { margin: 0; }
        @media (width <= 600px) { time { margin: 0; } }
      }
    `);
    expect(found.size).toBe(0);
  });

  test("accepts ui.app, ui.reset and ui.tokens", () => {
    const found = scanStylesheet(`
      @layer ui.reset, ui.tokens, ui.app;
      @layer ui.reset { .app-a { color: var(--ui-ink); } }
      @layer ui.app { .app-b { color: var(--ui-ink); } }
    `);
    expect(found.get("app-layer")).toBeUndefined();
  });

  test("allows only ui.app, ui.reset and ui.tokens as layer names", () => {
    const found = scanStylesheet(`
      @layer ui.reset, tracker.elements, ui.app, ui.components;
      @layer ui.tracker { .app-v { color: var(--ui-ink); } }
      @layer tracker.base { .app-x { color: var(--ui-ink); } }
      @layer { .app-y { color: var(--ui-ink); } }
      @layer ui { .app-z { color: var(--ui-ink); } }
      @layer ui.app { @layer inner { .app-w { color: var(--ui-ink); } } }
    `);
    // tracker.elements, ui.components, ui.tracker, tracker.base, anonymous, bare "ui"
    expect(found.get("app-layer")).toBe(6);
  });

  test("finds layers declared inside @media, @supports and @container", () => {
    const found = scanStylesheet(`
      @media (min-width: 1px) { @layer rogue { a { margin: 0; } } }
      @supports (display: grid) { @layer other, ui.app; }
      @container (width > 1px) { @media print { @layer deep { .x { color: var(--ui-ink); } } } }
      @media (min-width: 1px) { @layer ui.app { a { margin: 0; } } }
      .wrap { @layer nested-in-rule { .y { color: var(--ui-ink); } } }
    `);
    // rogue, other, deep: conditional rules do not start a layer namespace.
    expect(found.get("app-layer")).toBe(3);
  });
});

describe("scanModule", () => {
  test("counts inline type, deprecated imports, props, classes and theme keys", () => {
    const source = `
      import { Card, type TagProps, Button, PageBody as Body } from "@shepherdjerred/console-ui";
      import { Tag } from "./local-tag.tsx";
      const theme = createThemeStore("golink-theme");
      const shared = createThemeStore();
      const fake = createThemeStore(undefined, environment);
      const named = createThemeStore("ops-theme", environment);
      export const x = <Button size="page" style={{ fontSize: 12, fontWeight: 600 }}>
        <table className="ui-data"><tbody className="ui-table" /></table>
      </Button>;
    `;
    expect(Object.fromEntries(scanModule(source, true))).toEqual({
      "inline-typography": 2,
      "deprecated-import": 2,
      "deprecated-prop": 1,
      "deprecated-class": 1,
      "theme-store-key": 1,
    });
  });

  test("ignores inline typography outside TSX", () => {
    expect(scanModule("const axis = { fontSize: 11 };", false).size).toBe(0);
  });
});

describe("scanIndexHtml", () => {
  test("wants light and dark theme-color metas equal to the bg token", () => {
    expect(
      scanIndexHtml(`
        <meta name="theme-color" media="(prefers-color-scheme: light)" content="#ecede6" />
        <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#111210" />`),
    ).toBe(0);
    expect(scanIndexHtml('<meta name="theme-color" content="#f5f5f4" />')).toBe(
      3,
    );
  });
});

describe("checkConformance", () => {
  const root = path.join(import.meta.dirname, "fixtures", "app");
  const fixture = path.join(root, "client");

  test("passes when the allowlist matches exactly", async () => {
    expect(
      await checkConformance(
        fixture,
        [
          {
            rule: "colour-literal",
            file: "client/styles.css",
            count: 1,
            reason: "x",
          },
          { rule: "theme-color", file: "index.html", count: 2, reason: "x" },
        ],
        { root },
      ),
    ).toEqual([]);
  });

  test("fails when a count rises, falls or a stale entry remains", async () => {
    const problems = await checkConformance(
      fixture,
      [
        {
          rule: "colour-literal",
          file: "client/styles.css",
          count: 2,
          reason: "x",
        },
        { rule: "local-copy", file: "client/styles.css", count: 1, reason: "" },
        { rule: "made-up", file: "client/app.tsx", count: 1, reason: "x" },
      ],
      { root },
    );
    expect(problems).toEqual([
      "client/styles.css local-copy: give a reason.",
      'Unknown rule "made-up" for client/app.tsx.',
      "client/styles.css: 1 × colour-literal, allowlist has 2. Lower the allowlist entry to 1.",
      "index.html: 2 × theme-color, allowlist has 0. index.html has light and dark `theme-color` metas equal to the `bg` token.",
      "client/styles.css: no local-copy left; remove the allowlist entry.",
      "client/app.tsx: no made-up left; remove the allowlist entry.",
    ]);
  });

  test("checks Option A platform shell adoption when requirePlatformShell is enabled", async () => {
    expect(scanThemeBootstrapHtml("<html><head></head></html>")).toBe(1);
    expect(
      scanThemeBootstrapHtml(
        `<html><head><script>${THEME_BOOTSTRAP_INLINE_SCRIPT}</script></head></html>`,
      ),
    ).toBe(0);
    expect(
      scanThemeBootstrapHtml(
        `<html><head><script type="module">${THEME_BOOTSTRAP_INLINE_SCRIPT}</script></head></html>`,
      ),
    ).toBe(1);

    expect(
      Object.fromEntries(
        scanPlatformShellAdoption([
          "export const App = () => <ShellFrame sidebar={<Sidebar />} />;",
        ]),
      ),
    ).toEqual({
      "missing-console-shell": 1,
      "missing-command-palette": 1,
    });
    expect(
      Object.fromEntries(
        scanPlatformShellAdoption([
          "export const App = () => <><ConsoleShell /><ConsoleCommandPalette /></>;",
        ]),
      ),
    ).toEqual({});

    const problems = await checkConformance(
      fixture,
      [
        {
          rule: "colour-literal",
          file: "client/styles.css",
          count: 1,
          reason: "x",
        },
        { rule: "theme-color", file: "index.html", count: 2, reason: "x" },
      ],
      { root, requirePlatformShell: true },
    );
    expect(problems).toEqual([
      ".: 1 × missing-command-palette, allowlist has 0. Operator consoles wire `ConsoleCommandPalette` (or `CommandPalette`) for cross-console ⌘K.",
      ".: 1 × missing-console-shell, allowlist has 0. Operator consoles mount `ConsoleShell` rather than raw `ShellFrame` + `Sidebar`.",
      "index.html: 1 × missing-theme-bootstrap, allowlist has 0. index.html includes the synchronous `ops-theme` anti-FOUC bootstrap script before styles/modules.",
    ]);
  });
});
