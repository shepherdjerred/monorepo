import * as Sentry from "@sentry/browser";
import type { ErrorEvent, StackFrame } from "@sentry/browser";
import { errorsBrowserOptions } from "./index.ts";

const EXTENSION_FRAME_SCHEMES = [
  "webkit-masked-url://",
  "chrome-extension://",
  "moz-extension://",
  "safari-extension://",
  "safari-web-extension://",
] as const;

const ANONYMOUS_FRAME_LOCATIONS = new Set([
  "",
  "<anonymous>",
  "[native code]",
  "native",
]);

function stripUrlParameters(value: string): string {
  const index = value.search(/[?#]/u);
  return index < 0 ? value : value.slice(0, index);
}

function frameLocations(frame: StackFrame): string[] {
  const locations: string[] = [];
  if (typeof frame.filename === "string") locations.push(frame.filename);
  if (typeof frame.abs_path === "string") locations.push(frame.abs_path);
  return locations;
}

function isExtensionFrame(frame: StackFrame): boolean {
  return frameLocations(frame).some((location) => {
    const normalized = location.toLowerCase();
    return EXTENSION_FRAME_SCHEMES.some((scheme) =>
      normalized.startsWith(scheme),
    );
  });
}

function isAnonymousFrame(frame: StackFrame): boolean {
  return frameLocations(frame).every((location) =>
    ANONYMOUS_FRAME_LOCATIONS.has(location.trim()),
  );
}

/**
 * Identifies third-party browser extension errors (frames originating solely
 * from extension/masked URL schemes without any first-party frames) and
 * stackless third-party noise (unhandled global errors/rejections with no
 * stack frames, or any stackless exception when messages are redacted).
 */
export function isThirdPartyBrowserError(
  event: ErrorEvent,
  options?: { readonly dropStacklessExceptions?: boolean },
): boolean {
  const exceptions = event.exception?.values ?? [];
  if (exceptions.length === 0) return false;
  const frames = exceptions.flatMap(
    (exception) => exception.stacktrace?.frames ?? [],
  );
  if (frames.length > 0) {
    return (
      frames.some((frame) => isExtensionFrame(frame)) &&
      frames.every(
        (frame) => isExtensionFrame(frame) || isAnonymousFrame(frame),
      )
    );
  }
  if (options?.dropStacklessExceptions === true) return true;
  return exceptions.every(
    (exception) =>
      exception.mechanism?.handled === false ||
      exception.mechanism?.type.startsWith("auto.browser.global_handlers.") ===
        true,
  );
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
): ErrorEvent | null {
  if (isThirdPartyBrowserError(event, { dropStacklessExceptions: true })) {
    return null;
  }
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
    ...errorsBrowserOptions({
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
