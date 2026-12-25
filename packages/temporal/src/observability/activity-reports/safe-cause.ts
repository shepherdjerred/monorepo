import { ApplicationFailure } from "@temporalio/activity";
import { z } from "zod";
import { classifyActivityFailure, ERROR_CLASS } from "./failure-tags.ts";

/**
 * What a sanitizing Activity wrapper may say about the error it replaces.
 * Messages are never included: they can hold provider URLs, tokens, titles and
 * queries. Every field is matched against a closed shape instead of redacted.
 */
export type SafeCause = {
  readonly errorClass: string;
  readonly errorCode?: string;
  readonly reason: string;
  readonly stack: readonly string[];
  /** Where a schema check failed, such as `payload.[].generation`. */
  readonly schemaPaths?: readonly string[];
};

/** Prisma, errno, Node, SQLSTATE and this repository's failure type codes. */
const ERROR_CODE =
  /^(?:P\d{4}|E[A-Z][A-Z0-9_]{1,30}|ERR_[A-Z0-9_]{1,60}|[0-9A-Z]{5}|Connection[A-Za-z]{1,20})$/u;
const FAILURE_TYPE = /^[A-Za-z]\w{0,79}$/u;
/** The closed `IntegrationFailure` union of the Media provider clients. */
const INTEGRATION_KINDS: ReadonlySet<string> = new Set([
  "authentication",
  "rate-limited",
  "unavailable",
  "invalid-response",
  "outcome-unknown",
  "interaction-required",
  "unsupported-target",
  "conflict",
]);
const STACK_LINE =
  /^\s*at (?:([\w$.<>#[\] ]{1,120}) \()?(?:file:\/\/)?([\w./@+-]{1,300}):(\d{1,7}):(\d{1,7})\)?$/u;
const STACK_FRAME = /^(?:[\w$.<>#[\] ]{1,120} )?\([\w./@+-]{1,300}:\d+:\d+\)$/u;
/** A field name from a schema. Ids, titles and other record keys do not match. */
const FIELD_NAME = /^[a-z][A-Za-z]{0,39}$/u;
/** Records keyed by text the owner types, which can look like a field name. */
const OWNER_KEYED_RECORDS: ReadonlySet<PropertyKey> = new Set(["tagScores"]);
const MAX_SCHEMA_PATHS = 5;
const MAX_PATH_DEPTH = 8;
const MAX_FRAMES = 12;
const MAX_CAUSE_DEPTH = 16;

/** The Errors event context that carries a replaced error's code locations. */
export const ACTIVITY_CAUSE_CONTEXT = "activityCause";

const causes = new WeakMap<Error, SafeCause>();

/** Drop the machine-specific prefix, so a frame reads as a repository path. */
function repositoryPath(path: string): string {
  const start = /(?:^|\/)((?:packages|node_modules)\/.*)$/u.exec(path);
  return start?.[1] ?? path;
}

/**
 * The code locations of a stack. The message is cut off by content because it
 * can span lines and imitate a frame; a stack that no longer contains its
 * message cannot be separated from it, so it is dropped.
 */
function safeStack(error: Error): string[] {
  const { stack, message } = error;
  if (stack === undefined) return [];
  const start = stack.indexOf(message);
  if (start === -1) return [];
  return stack
    .slice(start + message.length)
    .split("\n")
    .flatMap((line) => {
      const frame = STACK_LINE.exec(line);
      if (frame === null) return [];
      const [, name, path = "", row = "", column = ""] = frame;
      const location = `(${repositoryPath(path)}:${row}:${column})`;
      return [name === undefined ? location : `${name} ${location}`];
    })
    .slice(0, MAX_FRAMES);
}

function codeOf(error: Error): string | undefined {
  if (
    "code" in error &&
    typeof error.code === "string" &&
    ERROR_CODE.test(error.code)
  )
    return error.code;
  if (
    error.name === "IntegrationError" &&
    "kind" in error &&
    typeof error.kind === "string" &&
    INTEGRATION_KINDS.has(error.kind)
  )
    return error.kind;
  return error instanceof ApplicationFailure &&
    typeof error.type === "string" &&
    FAILURE_TYPE.test(error.type)
    ? error.type
    : undefined;
}

function firstCode(error: Error): string | undefined {
  let cause: unknown = error;
  for (
    let depth = 0;
    depth < MAX_CAUSE_DEPTH && cause instanceof Error;
    depth++
  ) {
    const code = codeOf(cause);
    if (code !== undefined) return code;
    cause = cause.cause;
  }
  return undefined;
}

/**
 * The fields a schema check rejected. Values and issue messages are left out.
 * A path can also hold a record's own key, which is data: an array index
 * becomes `[]` and any segment that is not shaped like a field name `*`.
 */
function schemaPathsOf(error: Error): string[] | undefined {
  let cause: unknown = error;
  for (
    let depth = 0;
    depth < MAX_CAUSE_DEPTH && cause instanceof Error;
    depth++
  ) {
    if (cause instanceof z.ZodError) {
      const paths = cause.issues.map(({ code, path }) =>
        path
          .slice(0, MAX_PATH_DEPTH)
          .map((segment, index) => {
            if (typeof segment === "number") return "[]";
            const isRecordKey =
              (code === "invalid_key" && index === path.length - 1) ||
              OWNER_KEYED_RECORDS.has(path[index - 1] ?? "");
            return !isRecordKey &&
              typeof segment === "string" &&
              FIELD_NAME.test(segment)
              ? segment
              : "*";
          })
          .join("."),
      );
      return [...new Set(paths)].slice(0, MAX_SCHEMA_PATHS);
    }
    cause = cause.cause;
  }
  return undefined;
}

export function describeSafeCause(error: unknown): SafeCause {
  const reason = classifyActivityFailure(error);
  if (!(error instanceof Error))
    return { errorClass: "NonError", reason, stack: [] };
  const errorCode = firstCode(error);
  const schemaPaths = schemaPathsOf(error);
  return {
    errorClass: ERROR_CLASS.test(error.name) ? error.name : "Error",
    ...(errorCode === undefined ? {} : { errorCode }),
    reason,
    stack: safeStack(error),
    ...(schemaPaths === undefined ? {} : { schemaPaths }),
  };
}

/** Attach a description to the failure that replaces the original error. */
export function recordSafeCause(failure: Error, cause: SafeCause): void {
  causes.set(failure, cause);
}

export function recordedSafeCause(failure: unknown): SafeCause | undefined {
  return failure instanceof Error ? causes.get(failure) : undefined;
}

const SafeFrameSchema = z.string().regex(STACK_FRAME);

/** Keep only well-formed frames of a stack that is about to leave the worker. */
export function sanitizeSafeStack(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .flatMap((candidate) => {
      const frame = SafeFrameSchema.safeParse(candidate);
      return frame.success ? [frame.data] : [];
    })
    .slice(0, MAX_FRAMES);
}
