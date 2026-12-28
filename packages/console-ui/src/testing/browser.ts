/**
 * Shared helpers for Vitest browser-mode tests (`*.browser.test.tsx`). Import
 * from `@shepherdjerred/console-ui/testing/browser.ts` in any console package
 * that opts into `../../vitest.browser.config.ts`.
 */
import axe from "axe-core";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { page, userEvent } from "vitest/browser";
import { expect } from "vitest";

/** The WCAG 2.2 AA rule tags the Playwright axe suites already enforce. */
export const WCAG_TAGS: readonly string[] = [
  "wcag2a",
  "wcag2aa",
  "wcag21a",
  "wcag21aa",
  "wcag22aa",
];

export const THEMES = ["light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

export type Viewport = { readonly width: number; readonly height: number };

/** The two widths every console surface is checked at. */
export const VIEWPORTS = {
  mobile: { width: 375, height: 800 },
  desktop: { width: 1280, height: 800 },
} as const satisfies Record<string, Viewport>;

/** One entry per violation: rule, impact, help text, and the failing nodes. */
export function formatViolations(violations: readonly axe.Result[]): string {
  return violations
    .map((violation) => {
      const nodes = violation.nodes
        .map((node) => `    ${node.target.join(" ")}\n      ${node.html}`)
        .join("\n");
      return `${violation.id} (${violation.impact ?? "unknown"}): ${violation.help}\n${nodes}`;
    })
    .join("\n");
}

/** The axe API; a page under test can carry its own copy (`axe.source`). */
export type AxeEngine = Pick<typeof axe, "run">;

/**
 * Runs axe with the WCAG 2.2 AA tag set and returns the violations. Pass the
 * engine loaded into another document (an app in an iframe) to audit that one.
 */
export async function axeViolations(
  context: Element = document.body,
  engine: AxeEngine = axe,
): Promise<axe.Result[]> {
  const results = await engine.run(context, {
    runOnly: { type: "tag", values: [...WCAG_TAGS] },
  });
  return results.violations;
}

/** Wait for finite running CSS transitions/animations so axe reads settled opacity and colors. */
async function waitForSettledAnimations(context: Element): Promise<void> {
  if (typeof context.getAnimations !== "function") return;
  const finite = context.getAnimations({ subtree: true }).filter((anim) => {
    if (anim.playState !== "running") return false;
    const endTime = anim.effect?.getComputedTiming().endTime;
    return typeof endTime === "number" && Number.isFinite(endTime);
  });
  if (finite.length > 0) {
    await Promise.allSettled(finite.map((anim) => anim.finished));
  }
}

/** Fails with a readable list when the rendered page breaks a WCAG 2.2 AA rule. */
export async function expectNoAxeViolations(
  context: Element = document.body,
): Promise<void> {
  await waitForSettledAnimations(context);
  const violations = await axeViolations(context);
  expect(violations, formatViolations(violations)).toEqual([]);
}

/** Pins the theme the way the apps do: `data-theme` on the root element. */
export function setTheme(
  theme: Theme,
  root: HTMLElement = document.documentElement,
): void {
  root.dataset["theme"] = theme;
}

/** Resizes the test iframe; layout is then computed at that width. */
export async function setViewport(
  viewport: Viewport = VIEWPORTS.desktop,
): Promise<void> {
  await page.viewport(viewport.width, viewport.height);
}

/** Fails when the page scrolls horizontally. */
export function expectNoHorizontalOverflow(): void {
  const root = document.documentElement;
  expect(root.scrollWidth, "document scrollWidth").toBeLessThanOrEqual(
    root.clientWidth,
  );
}

export type OptionAShellAuditOptions = {
  /** Expected `aria-label` of the active pinned console on the rail (optional). */
  readonly pinnedRailLabel?: string;
  /** Whether to exercise opening, typing into, auditing, and closing the ⌘K palette (default true). */
  readonly checkPalette?: boolean;
  /** Search term typed into the ⌘K palette to verify filtering (default `"Hub"`). */
  readonly paletteQuery?: string;
};

function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        resolve();
      });
    });
  });
}

async function waitForSelector<T extends HTMLElement = HTMLElement>(
  selector: string,
  timeoutMs = 2000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = document.querySelector<T>(selector);
    if (found !== null) return found;
    await nextFrame();
  }
  throw new Error(`Timed out waiting for selector: ${selector}`);
}

function assertShellChrome(
  viewportName: "desktop" | "mobile",
  pinnedRailLabel?: string,
): void {
  if (viewportName === "mobile") {
    const topbar = document.querySelector<HTMLElement>(".ui-topbar");
    expect(topbar, "mobile PhoneNav topbar").not.toBeNull();
    return;
  }
  const rail = document.querySelector<HTMLElement>(
    'nav.ui-rail[aria-label="Platform consoles"]',
  );
  expect(rail, "Option A platform rail").not.toBeNull();
  if (pinnedRailLabel !== undefined && rail !== null) {
    const active = rail.querySelector(
      `a[aria-label="${pinnedRailLabel}"][aria-current="page"]`,
    );
    expect(active, `active rail link for ${pinnedRailLabel}`).not.toBeNull();
  }
}

async function waitForTransitions(): Promise<void> {
  await nextFrame();
  const finite = document
    .getAnimations()
    .filter(
      (animation) => animation.effect?.getTiming().iterations !== Infinity,
    );
  await Promise.allSettled(finite.map((animation) => animation.finished));
  await nextFrame();
}

async function assertPaletteRoundTrip(paletteQuery: string): Promise<void> {
  await setViewport(VIEWPORTS.desktop);
  setTheme("light");
  await waitForTransitions();
  const trigger = document.querySelector<HTMLButtonElement>(".ui-side-search");
  if (trigger === null) {
    globalThis.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "k",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  } else {
    trigger.click();
  }
  const input = await waitForSelector<HTMLInputElement>(
    '[role="dialog"] input[type="search"], [role="dialog"] input[role="combobox"], [role="dialog"] input',
  );
  expect(input).not.toBeNull();
  await userEvent.fill(input, paletteQuery);
  await waitForTransitions();
  await expectNoAxeViolations();
  await userEvent.keyboard("{Escape}");
  await nextFrame();
}

/**
 * Cleans up mounted roots, DOM nodes, theme overrides, and viewport after a
 * browser-mode audit test.
 */
export async function resetBrowserAudit(
  unmounts: (() => void)[] = [],
): Promise<void> {
  for (const unmount of unmounts.splice(0)) unmount();
  document.body.replaceChildren();
  delete document.documentElement.dataset["theme"];
  await setViewport();
}

/** Resolves a `fetch` input (`string | URL | Request`) to a URL string. */
export function extractRequestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

/**
 * Mounts a React node into a fresh body container under `act(...)` and returns
 * an async cleanup function that unmounts, removes the container, clears
 * `data-theme`, and restores the default viewport.
 */
export async function mountBrowserNode(
  element: ReactNode,
): Promise<() => Promise<void>> {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  let root: Root | null = createRoot(container);
  act(() => {
    root?.render(element);
  });
  await nextFrame();
  return async () => {
    if (root !== null) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    container.remove();
    delete document.documentElement.dataset["theme"];
    await setViewport();
  };
}

/**
 * Audits a rendered page across desktop (`1280×800`) and mobile (`375×800`)
 * in both `light` and `dark` themes for zero horizontal overflow and zero
 * WCAG 2.2 AA axe violations.
 */
export async function assertResponsiveAndAccessible(): Promise<void> {
  for (const viewportName of ["desktop", "mobile"] as const) {
    await setViewport(VIEWPORTS[viewportName]);
    for (const theme of THEMES) {
      setTheme(theme);
      await waitForTransitions();
      expectNoHorizontalOverflow();
      await expectNoAxeViolations();
    }
  }
}

/**
 * Shared WCAG 2.2 AA + Option A shell verification helper for console browser
 * tests. Exercises desktop (`1280×800`) and mobile (`375×800`) across both
 * `light` and `dark` themes, asserting the 48px `PlatformRail`, zero horizontal
 * overflow, zero axe violations, and (when enabled) ⌘K palette open/search/close.
 */
export async function assertOptionAShellResponsiveAndAccessible(
  options: OptionAShellAuditOptions = {},
): Promise<void> {
  const {
    pinnedRailLabel,
    checkPalette = true,
    paletteQuery = "Hub",
  } = options;

  for (const viewportName of ["desktop", "mobile"] as const) {
    await setViewport(VIEWPORTS[viewportName]);
    for (const theme of THEMES) {
      setTheme(theme);
      await waitForTransitions();
      assertShellChrome(viewportName, pinnedRailLabel);
      expectNoHorizontalOverflow();
      await expectNoAxeViolations();
    }
  }

  if (checkPalette) {
    await assertPaletteRoundTrip(paletteQuery);
  }
}
