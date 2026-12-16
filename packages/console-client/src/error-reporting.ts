import * as Sentry from "@sentry/browser";
import { bugsinkBrowserOptions } from "@shepherdjerred/bugsink-config";
import { sanitizeBrowserError } from "@shepherdjerred/bugsink-config/browser";
import {
  CONSOLE_ERROR_PROJECTS,
  type OperatorConsoleId,
} from "@shepherdjerred/ops-model/tool-links.ts";

/**
 * Only production builds running on the console's own canonical tailnet host
 * send browser errors; tests, development, excluded consoles (`errors`), and
 * unseeded projects stay local.
 */
export function initConsoleBrowserErrors(options: {
  readonly service: OperatorConsoleId;
  readonly production: boolean;
  readonly release: unknown;
  readonly hostname: string;
}): void {
  const project = CONSOLE_ERROR_PROJECTS[options.service];
  if (!options.production) return;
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
      return sanitizeBrowserError(event, options.service);
    },
  });
}

/** React boundaries consume caught errors, so pass them to the SDK explicitly. */
export function reportCaughtConsoleError(error: unknown): void {
  Sentry.captureException(error);
  console.error(error);
}
