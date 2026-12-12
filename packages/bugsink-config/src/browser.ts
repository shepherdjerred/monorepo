import * as Sentry from "@sentry/browser";
import type { ErrorEvent } from "@sentry/browser";
import { bugsinkBrowserOptions } from "./index.ts";

function stripUrlParameters(value: string): string {
  const index = value.search(/[?#]/u);
  return index < 0 ? value : value.slice(0, index);
}

/** Preserve stack locations while removing URL queries, fragments and locals. */
export function sanitizeBrowserStackFrames(event: ErrorEvent): ErrorEvent {
  for (const exception of event.exception?.values ?? []) {
    for (const frame of exception.stacktrace?.frames ?? []) {
      delete frame.vars;
      if (frame.filename !== undefined)
        frame.filename = stripUrlParameters(frame.filename);
      if (frame.abs_path !== undefined)
        frame.abs_path = stripUrlParameters(frame.abs_path);
    }
  }
  return event;
}

/** Retain stack locations and controlled tags without browser or application data. */
export function sanitizeBrowserError(
  event: ErrorEvent,
  service: string,
): ErrorEvent {
  delete event.request;
  delete event.user;
  delete event.breadcrumbs;
  delete event.extra;
  delete event.message;
  delete event.contexts;
  delete event.transaction;
  delete event.server_name;
  delete event.logentry;
  event.tags = { service, surface: "browser" };
  for (const exception of event.exception?.values ?? [])
    exception.value = "[redacted]";
  return sanitizeBrowserStackFrames(event);
}

/** Start a static site's reporting only on explicitly declared production hosts. */
export function initStaticBrowserErrors(options: {
  readonly dsn: string;
  readonly service: string;
  readonly hostname: string;
  readonly allowedHosts: readonly string[];
  readonly production: boolean;
  readonly release: unknown;
}): void {
  if (!options.production || !options.allowedHosts.includes(options.hostname))
    return;
  Sentry.init({
    ...bugsinkBrowserOptions({
      dsn: options.dsn,
      environment: "production",
      release: options.release,
    }),
    initialScope: { tags: { service: options.service, surface: "browser" } },
    beforeSend(event) {
      return sanitizeBrowserError(event, options.service);
    },
  });
}

/** React boundaries consume caught exceptions, so report them explicitly. */
export function reportCaughtBrowserError(error: unknown): void {
  Sentry.captureException(error);
  console.error(error);
}
