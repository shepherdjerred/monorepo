import * as Sentry from "@sentry/browser";
import { bugsinkBrowserOptions } from "@shepherdjerred/errors-config";
import { prepareBrowserError } from "@shepherdjerred/errors-config/browser";
import { recoverFromStalePage } from "@shepherdjerred/errors-config/browser-failures";
import {
  CONSOLE_ERROR_PROJECTS,
  type OperatorConsoleId,
} from "@shepherdjerred/ops-model/tool-links.ts";

/** The server fills the HTML shell at request time. Vite dev uses the template. */
export function consolePageRelease(production: boolean): string | undefined {
  if (!production) return undefined;
  const release = document.querySelector<HTMLMetaElement>(
    'meta[name="console-release"]',
  )?.content;
  if (
    release === undefined ||
    release === "__CONSOLE_RELEASE__" ||
    release.trim() === ""
  ) {
    throw new Error("Missing console release in the served index");
  }
  return release;
}

/**
 * Only production builds running on the console's own canonical tailnet host
 * send browser errors; tests, development, excluded consoles (`errors`), and
 * unseeded projects stay local. Call it from a module that `main.tsx` imports
 * before the application, so a failure while the page loads is reported too.
 */
export function initConsoleBrowserErrors(options: {
  readonly service: OperatorConsoleId;
  readonly production: boolean;
  readonly release: unknown;
  readonly hostname: string;
  readonly recoverFromStalePage?: (release: unknown) => void;
}): void {
  const project = CONSOLE_ERROR_PROJECTS[options.service];
  if (!options.production) return;
  (options.recoverFromStalePage ?? recoverFromStalePage)(options.release);
  if (project?.publicKey === undefined || project.publicKey === null) return;
  if (project.projectId === null) return;
  if (options.hostname !== project.hostname) return;
  Sentry.init({
    ...bugsinkBrowserOptions({
      dsn: `https://${project.publicKey}@logging.sjer.red/${String(project.projectId)}`,
      environment: "production",
      release: options.release,
    }),
    initialScope: { tags: { service: options.service, surface: "browser" } },
    beforeSend(event) {
      return prepareBrowserError(event, options.service);
    },
  });
}

const reportedErrors = new WeakSet<object>();

/**
 * React boundaries consume caught errors, so pass them to the SDK explicitly.
 * Deduplicates object errors so a boundary's `componentDidCatch` and React's
 * `createRoot({ onCaughtError })` do not report the same exception twice.
 */
export function reportCaughtConsoleError(error: unknown): void {
  if (typeof error === "object" && error !== null) {
    if (reportedErrors.has(error)) return;
    reportedErrors.add(error);
  }
  Sentry.captureException(error);
  console.error(error);
}
