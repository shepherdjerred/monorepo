import type { ErrorEvent } from "@sentry/bun";

/** No request data, provider responses or exception messages leave the worker. */
export function sanitizeWorkerError(event: ErrorEvent): ErrorEvent {
  delete event.request;
  delete event.user;
  delete event.extra;
  delete event.contexts;
  delete event.breadcrumbs;
  delete event.tags;
  delete event.logentry;
  delete event.server_name;
  delete event.transaction;
  if (
    event.message !== undefined &&
    !/^Temporal activity failed: [A-Za-z]\w{0,79}$/.test(event.message) &&
    event.message !== "Delivery stage Job failed"
  )
    event.message = "Error details redacted";
  for (const exception of event.exception?.values ?? []) {
    exception.value = "Error details redacted";
    for (const frame of exception.stacktrace?.frames ?? []) delete frame.vars;
  }
  return event;
}
