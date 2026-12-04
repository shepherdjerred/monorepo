/**
 * What the browser side of the audit receives from the global setup: one
 * entry per console, either where its fixture server answers and which pages
 * to open, or why it could not start. Shared by the Node setup and the
 * browser tests, so it imports nothing platform-specific.
 */
export const VIEW_NAMES = ["list", "detail"] as const;
export type ViewName = (typeof VIEW_NAMES)[number];

export type ConsoleView = {
  /** Path and search on the console's origin. */
  readonly path: string;
  /** Text the page shows once its fixture data has rendered. */
  readonly ready: string;
};

export type ConsoleViews = Readonly<Record<ViewName, ConsoleView>>;

export type AuditTarget =
  | {
      readonly id: string;
      readonly name: string;
      readonly origin: string;
      readonly views: ConsoleViews;
    }
  | { readonly id: string; readonly name: string; readonly error: string };

/** Every console the audit opens, in contact-sheet order. */
export const CONSOLE_IDS = [
  "hub",
  "incidents",
  "security",
  "delivery",
  "errors",
  "flags",
  "golink",
  "mail",
  "feeds",
  "charts",
  "ci-cache",
  "tracker",
  "artifacts",
  "experiments",
  "agents",
  "test-engine",
  "analytics",
] as const;
export type ConsoleId = (typeof CONSOLE_IDS)[number];

/** One screenshot: `<console>/<view>-<theme>-<width>.png`. */
export function screenshotName(
  view: ViewName,
  theme: string,
  width: number,
): string {
  return `${view}-${theme}-${String(width)}.png`;
}

/** Where the proxy serves axe-core on each console origin. */
export const AXE_PATH = "/__console-audit/axe.js";

/** The output folders, under the directory the global setup provides. */
export const SHEET_FOLDER = "contact-sheet";
export const RESULTS_FOLDER = "results";

/** One audited page of one console, under the setup's output directory. */
export type ShotLocation = {
  readonly output: string;
  readonly id: string;
  readonly view: ViewName;
  readonly theme: string;
  readonly width: number;
};

/** Where a view's screenshot goes: inside the contact sheet's folder. */
export function screenshotPath(at: ShotLocation): string {
  return `${at.output}/${SHEET_FOLDER}/${at.id}/${screenshotName(at.view, at.theme, at.width)}`;
}

/** Where a view's failed checks go, as JSON. */
export function resultPath(at: ShotLocation): string {
  return `${at.output}/${RESULTS_FOLDER}/${at.id}/${at.view}-${at.theme}-${String(at.width)}.json`;
}

declare module "vitest" {
  // `provide`/`inject` keys shared between the global setup and the tests.
  // Declaration merging with Vitest's ProvidedContext requires an interface.
  export interface ProvidedContext {
    consoleAuditTargets: readonly AuditTarget[];
    consoleAuditOutput: string;
  }
}
