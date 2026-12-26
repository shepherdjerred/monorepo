import type {
  Breadcrumb,
  ErrorEvent,
  Exception,
  StackFrame,
} from "@sentry/core";

/**
 * The one redaction policy for error reports. Errors is private to its owner,
 * so messages, IDs and context are kept; only credentials are removed.
 * `contracts/scrub-cases.json` holds the cases every language's copy must pass.
 */
const REDACTED = "[REDACTED]";
const MAX_TEXT_LENGTH = 8192;
const MAX_DEPTH = 8;

/** Whole names and endings. "tokens" is a count, so it does not match. */
const SECRET_KEY =
  /(?:^|[_-])(?:authorization|cookies?|dsn)$|(?:(?:api|access|private|secret)[_-]?key|secret|password|passwd|token|credentials?|signature)$/iu;
/** Query parameters that are only secret inside a URL. */
const SECRET_PARAMETER = /^(?:sig|key|code)$/iu;

export function isSecretKey(key: string): boolean {
  return SECRET_KEY.test(key);
}

type Rule = (text: string) => string;

/** Credentials recognized by their own shape. */
const SHAPES: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gu,
  /(?:https?:\/\/)?(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+/giu,
  /\b(?:gh[pousr]_|github_pat_|glpat-|xox[abprs]-)[\w-]{10,}/gu,
  /\bsk-[\w-]{16,}/gu,
  /\bAKIA[0-9A-Z]{16}\b/gu,
  /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]+/gu,
];

/**
 * `name=value` and `name: value`. A plain name is passed over without its
 * value, because the value can be another assignment: `error: PASSWORD=x`.
 */
function scrubAssignments(text: string): string {
  const names = /(?<![?&\w-])([\w-]+)(=|: ?)/gu;
  const value = /[^\s"',}]+/uy;
  let scrubbed = "";
  let copied = 0;
  for (let match = names.exec(text); match !== null; match = names.exec(text)) {
    const [, name = "", separator] = match;
    // The header rule has done authorization, and "Unexpected token: x" is a
    // parser talking.
    if (
      !isSecretKey(name) ||
      /authorization$/iu.test(name) ||
      (separator !== "=" && /^token$/iu.test(name))
    )
      continue;
    value.lastIndex = names.lastIndex;
    if (!value.test(text)) continue;
    scrubbed += text.slice(copied, names.lastIndex) + REDACTED;
    copied = value.lastIndex;
    names.lastIndex = copied;
  }
  return scrubbed + text.slice(copied);
}

const RULES: readonly Rule[] = [
  ...SHAPES.map(
    (shape): Rule =>
      (text) =>
        text.replaceAll(shape, REDACTED),
  ),
  // A known scheme has one credential; any other value runs to the end of the line.
  (text) =>
    text.replaceAll(
      /\b((?:proxy-)?authorization["']?\s*[:=]\s*["']?)(?:((?:bearer|basic|token)\s+)[^\s"',}]+|(?!(?:bearer|basic|token)\s)[^\n\r"',}]+)/giu,
      (_match, name: string, scheme: string | undefined) =>
        `${name}${scheme ?? ""}${REDACTED}`,
    ),
  (text) =>
    text.replaceAll(/\b((?:set-)?cookie["']?:)[^\n\r]+/giu, `$1 ${REDACTED}`),
  (text) => text.replaceAll(/\bBearer [\w.\-+/=]+/gu, `Bearer ${REDACTED}`),
  // user:password@host
  (text) => text.replaceAll(/:\/\/[^\s/@"'?#]+@/gu, `://${REDACTED}@`),
  (text) =>
    text.replaceAll(
      /([?&])([\w-]+)=[^&\s#"']+/gu,
      (match, start: string, name: string) =>
        isSecretKey(name) || SECRET_PARAMETER.test(name)
          ? `${start}${name}=${REDACTED}`
          : match,
    ),
  (text) =>
    text.replaceAll(
      /"([\w-]+)"(\s*:\s*)"(?:[^"\\]|\\.)*"/gu,
      (match, name: string, separator: string) =>
        isSecretKey(name) ? `"${name}"${separator}"${REDACTED}"` : match,
    ),
  scrubAssignments,
];

/** Remove credentials from free text, keeping everything else. */
export function scrubText(value: string): string {
  const text =
    value.length > MAX_TEXT_LENGTH
      ? `${value.slice(0, MAX_TEXT_LENGTH)}… [truncated]`
      : value;
  return removeCredentials(text);
}

/** `scrubText` without the length limit, for transcripts and archives. */
export function removeCredentials(text: string): string {
  let scrubbed = text;
  for (const rule of RULES) scrubbed = rule(scrubbed);
  return scrubbed;
}

/** Copy a JSON-like value with credentials removed by key and by content. */
export function scrubValue(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return scrubText(value);
  if (value === null || typeof value !== "object") return value;
  if (depth >= MAX_DEPTH) return "[truncated]";
  if (Array.isArray(value))
    return value.map((item) => scrubValue(item, depth + 1));
  return scrubRecord(value, depth);
}

function scrubRecord(value: object, depth = 0): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [
      key,
      isSecretKey(key) ? REDACTED : scrubValue(inner, depth + 1),
    ]),
  );
}

/**
 * A multi-line message, such as Prisma's code excerpt, is parsed as stack
 * frames. Real frames name a file, so anything else is dropped.
 */
function isRealFrame({ filename }: StackFrame): boolean {
  if (filename === undefined || /^(?:<anonymous>|native)$/u.test(filename))
    return true;
  return /[./:\\[]/u.test(filename) && !/[\n(){}"'`]/u.test(filename);
}

function scrubRequest(
  request: NonNullable<ErrorEvent["request"]>,
): NonNullable<ErrorEvent["request"]> {
  const { url, method } = request;
  return {
    ...(url === undefined ? {} : { url: scrubText(url) }),
    ...(method === undefined ? {} : { method }),
  };
}

function scrubTags(
  tags: NonNullable<ErrorEvent["tags"]>,
): NonNullable<ErrorEvent["tags"]> {
  return Object.fromEntries(
    Object.entries(tags).map(([key, value]) => {
      if (isSecretKey(key)) return [key, REDACTED];
      return [key, typeof value === "string" ? scrubText(value) : value];
    }),
  );
}

function scrubBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb {
  const { message, data } = breadcrumb;
  return {
    ...breadcrumb,
    ...(message === undefined ? {} : { message: scrubText(message) }),
    ...(data === undefined ? {} : { data: scrubRecord(data) }),
  };
}

function scrubException(exception: Exception): void {
  if (exception.value !== undefined)
    exception.value = scrubText(exception.value);
  const { stacktrace } = exception;
  if (stacktrace?.frames === undefined) return;
  stacktrace.frames = stacktrace.frames.filter((frame) => isRealFrame(frame));
  for (const frame of stacktrace.frames) delete frame.vars;
}

function scrubContexts(
  contexts: NonNullable<ErrorEvent["contexts"]>,
): NonNullable<ErrorEvent["contexts"]> {
  return Object.fromEntries(
    Object.entries(contexts).flatMap(([key, context]) =>
      context === undefined ? [] : [[key, scrubRecord(context)]],
    ),
  );
}

/**
 * Remove credentials from an event in place. Request bodies, headers, cookies
 * and local variables are never sent. Of a user only the ID is kept.
 */
export function scrubErrorEvent(event: ErrorEvent): ErrorEvent {
  delete event.logentry;
  if (event.message !== undefined) event.message = scrubText(event.message);
  if (event.transaction !== undefined)
    event.transaction = scrubText(event.transaction);
  if (event.request !== undefined) event.request = scrubRequest(event.request);
  if (event.user?.id === undefined) delete event.user;
  else event.user = { id: event.user.id };
  if (event.tags !== undefined) event.tags = scrubTags(event.tags);
  if (event.extra !== undefined) event.extra = scrubRecord(event.extra);
  if (event.contexts !== undefined)
    event.contexts = scrubContexts(event.contexts);
  if (event.breadcrumbs !== undefined)
    event.breadcrumbs = event.breadcrumbs.map((breadcrumb) =>
      scrubBreadcrumb(breadcrumb),
    );
  for (const exception of event.exception?.values ?? [])
    scrubException(exception);
  return event;
}
