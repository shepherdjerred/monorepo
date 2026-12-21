/**
 * Check 5: every console's built client, served with its fixture data and
 * opened in light and dark at 1280px and 375px, keeps the shared look. Each
 * page is screenshotted for the contact sheet before it is checked.
 */
import { afterEach, describe, expect, inject, test } from "vitest";
import { commands, page } from "vitest/browser";
import {
  THEMES,
  VIEWPORTS,
  axeViolations,
  formatViolations,
  setTheme,
  setViewport,
  type AxeEngine,
  type Theme,
  type Viewport,
} from "@shepherdjerred/console-ui/testing/browser.ts";
import { layoutFailures, measure } from "./checks.ts";
import {
  AXE_PATH,
  VIEW_NAMES,
  resultPath,
  screenshotPath,
  type AuditTarget,
  type ConsoleView,
  type ViewName,
} from "./views.ts";

const targets = inject("consoleAuditTargets");
const output = inject("consoleAuditOutput");

/** A console's fixture data can take a moment to arrive after load. */
const READY_TIMEOUT_MS = 30_000;
/** axe impacts that fail the audit. */
const BLOCKING_IMPACTS = new Set(["serious", "critical"]);

type Opened = {
  readonly frame: HTMLIFrameElement;
  readonly document: Document;
  readonly window: Window & { axe?: AxeEngine };
};

let frame: HTMLIFrameElement | undefined;

afterEach(async () => {
  frame?.remove();
  frame = undefined;
  await setViewport();
});

function frameDocument(element: HTMLIFrameElement): Document | null {
  return element.contentDocument;
}

async function open(
  origin: string,
  view: ConsoleView,
  theme: Theme,
  viewport: Viewport,
): Promise<Opened> {
  await setViewport(viewport);
  const element = document.createElement("iframe");
  element.title = "Console under audit";
  element.style.cssText =
    "position:fixed;inset:0;width:100%;height:100%;border:0;";
  const loaded = new Promise<void>((resolve) => {
    element.addEventListener("load", () => {
      resolve();
    });
  });
  element.src = `${origin}${view.path}`;
  document.body.append(element);
  frame = element;
  await loaded;
  try {
    await expect
      .poll(
        () => frameDocument(element)?.body.textContent.includes(view.ready),
        {
          timeout: READY_TIMEOUT_MS,
          message: `${view.path} never showed "${view.ready}"`,
        },
      )
      .toBe(true);
  } catch (error) {
    const doc = frameDocument(element);
    const title = doc?.title ?? "(no document)";
    const preview = (doc?.body.textContent ?? "")
      .replaceAll(/\s+/gu, " ")
      .trim()
      .slice(0, 160);
    throw new Error(
      `${view.path} never showed "${view.ready}" (title="${title}", body="${preview}")`,
      { cause: error },
    );
  }
  const appDocument = frameDocument(element);
  const appWindow = element.contentWindow;
  if (appDocument === null || appWindow === null) {
    throw new Error(`${view.path} has no document`);
  }
  setTheme(theme, appDocument.documentElement);
  await appDocument.fonts.ready;
  // Two frames: the theme's styles are applied and painted.
  await new Promise((resolve) => appWindow.requestAnimationFrame(resolve));
  await new Promise((resolve) => appWindow.requestAnimationFrame(resolve));
  return { frame: element, document: appDocument, window: appWindow };
}

/** Loads axe into the console's own document from its origin. */
async function axeFor(opened: Opened): Promise<AxeEngine> {
  if (opened.window.axe === undefined) {
    const script = opened.document.createElement("script");
    const loaded = new Promise<void>((resolve, reject) => {
      script.addEventListener("load", () => {
        resolve();
      });
      script.addEventListener("error", () => {
        reject(new Error("axe-core did not load into the console"));
      });
    });
    script.src = AXE_PATH;
    opened.document.head.append(script);
    await loaded;
  }
  const engine = opened.window.axe;
  if (engine === undefined) throw new Error("axe-core did not register");
  return engine;
}

const CASES = VIEW_NAMES.flatMap((view) =>
  THEMES.flatMap((theme) =>
    Object.values(VIEWPORTS).map((viewport) => ({ view, theme, viewport })),
  ),
);

function caseName(view: ViewName, theme: Theme, viewport: Viewport): string {
  return `${view} · ${theme} · ${String(viewport.width)}px`;
}

describe.each(targets)("$name", (target: AuditTarget) => {
  test.each(CASES)(
    "$view · $theme · $viewport.width px",
    async ({ view, theme, viewport }) => {
      if ("error" in target) throw new Error(target.error);
      const opened = await open(
        target.origin,
        target.views[view],
        theme,
        viewport,
      );
      const at = { output, id: target.id, view, theme, width: viewport.width };
      await page.screenshot({
        element: opened.frame,
        path: screenshotPath(at),
      });
      const layout = layoutFailures(measure(opened.document), viewport.width);
      const engine = await axeFor(opened);
      const allViolations = await axeViolations(opened.document.body, engine);
      const violations = allViolations.filter((violation) =>
        BLOCKING_IMPACTS.has(violation.impact ?? ""),
      );
      await commands.writeFile(
        resultPath(at),
        JSON.stringify({
          console: target.id,
          view,
          theme,
          width: viewport.width,
          failures: [
            ...layout,
            ...violations.map(
              (violation) =>
                `axe ${violation.id} (${violation.impact ?? "unknown"}): ${violation.help}`,
            ),
          ],
        }),
      );
      expect
        .soft(layout, `${target.name} ${caseName(view, theme, viewport)}`)
        .toEqual([]);
      expect.soft(violations, formatViolations(violations)).toEqual([]);
    },
  );
});
