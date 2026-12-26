// The error reporter, built as a file of its own. A page downloads it only
// after something fails (see report-errors.ts).
import {
  initStaticBrowserErrors as initReporter,
  reportUncaughtBrowserError as reportError,
} from "@shepherdjerred/bugsink-config/browser";

export function initStaticBrowserErrors(
  options: Parameters<typeof initReporter>[0],
): void {
  initReporter(options);
}

export function reportUncaughtBrowserError(error: unknown): void {
  reportError(error);
}
