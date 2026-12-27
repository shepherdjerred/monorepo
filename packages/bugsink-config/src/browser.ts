import * as Sentry from "@sentry/browser";
import type { ErrorEvent, StackFrame } from "@sentry/browser";
import { errorsBrowserOptions } from "./index.ts";
import { scrubErrorEvent } from "./scrub.ts";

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
 * stack frames). An error the app reported itself is kept without a stack.
 */
export function isThirdPartyBrowserError(event: ErrorEvent): boolean {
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

/** Add where the error happened, then remove credentials. */
export function prepareBrowserError(
  event: ErrorEvent,
  service: string,
): ErrorEvent | null {
  if (isThirdPartyBrowserError(event)) return null;
  const url =
    event.request?.url === undefined ? null : URL.parse(event.request.url);
  event.tags = {
    ...(url === null ? {} : { route: url.pathname }),
    ...event.tags,
    service,
    surface: "browser",
  };
  if (event.request?.url !== undefined)
    event.request.url = stripUrlParameters(event.request.url);
  return sanitizeBrowserStackFrames(scrubErrorEvent(event));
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
      return prepareBrowserError(event, options.service);
    },
  });
}

/** Report an error that a listener of our own caught before the SDK's did. */
export function reportUncaughtBrowserError(error: unknown): void {
  Sentry.captureException(error, {
    mechanism: { type: "generic", handled: false },
  });
}

/** React boundaries consume caught exceptions, so report them explicitly. */
export function reportCaughtBrowserError(error: unknown): void {
  Sentry.captureException(error);
  console.error(error);
}
