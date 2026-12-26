import { captureException, flush, init } from "@sentry/bun";
import type { ErrorEvent, EventHint } from "@sentry/core";
import {
  type ErrorContext,
  prepareServerError,
  reportingServerOptions,
  resolveErrorsDsn,
} from "./server.ts";

type Environment = Readonly<Record<string, string | undefined>>;

export type CliComponent = "cli" | "daemon" | "script";

export type CliErrorReportingOptions = {
  readonly service: string;
  readonly component?: CliComponent | undefined;
  readonly operation?: string | undefined;
  readonly environment?: string | undefined;
  readonly release?: string | undefined;
  readonly env?: Environment | undefined;
  readonly isUsageError?: ((error: unknown) => boolean) | undefined;
  readonly capture?:
    | ((error: unknown, context: ErrorContext) => void)
    | undefined;
  readonly flush?: (() => Promise<void>) | undefined;
};

const ARG_KEY_PATTERN = /^(?:argv|args|process_argv|command_?line)$/iu;
const SAFE_OPERATION_PATTERN = /^[a-z][a-z0-9_-]{0,47}$/u;
const USAGE_MESSAGE_PATTERN =
  /^(?:Usage:|Unknown (?:command|subcommand|action|option|flag|daemon action|agent command|session action|profile action|agent link subcommand)\b|Missing required\b|Use --|Choose --|Invalid TTL\b|Expected a base64url\b)/iu;

let cliReportingDsn: string | undefined;

/** Explicit error type for CLI usage mistakes that must never be sent to Errors. */
export class CliUsageError extends Error {
  readonly isUsageError = true;

  constructor(message: string) {
    super(message);
    this.name = "CliUsageError";
  }
}

/**
 * True when an error is a caller's CLI usage mistake (bad flags, unknown
 * subcommand, missing positional argument) rather than a crash or daemon bug.
 */
export function isUsageError(error: unknown): boolean {
  if (error instanceof CliUsageError) return true;
  if (!(error instanceof Error)) return false;
  if (Object.getOwnPropertyDescriptor(error, "isUsageError")?.value === true) {
    return true;
  }
  const code: unknown = Object.getOwnPropertyDescriptor(error, "code")?.value;
  if (typeof code === "string" && code.startsWith("ERR_PARSE_ARGS_")) {
    return true;
  }
  return USAGE_MESSAGE_PATTERN.test(error.message.trim());
}

/**
 * Keep only a plain command token (e.g. `pr`, `ci`, `discord`) as the
 * operation name so arbitrary CLI arguments, flags, paths, or values are never
 * recorded.
 */
export function safeCliOperation(
  raw: string | undefined,
  fallback = "cli",
): string {
  if (raw === undefined) return fallback;
  return SAFE_OPERATION_PATTERN.test(raw) ? raw : fallback;
}

function stripArgFields<T>(
  record: Readonly<Record<string, T>>,
): Record<string, T> {
  return Object.fromEntries(
    Object.entries(record).filter(([key]) => !ARG_KEY_PATTERN.test(key)),
  );
}

/**
 * Prepare a CLI/daemon error event: stamp service/component/operation tags,
 * strip any argument fields from tags/extra/contexts, and apply the shared
 * credential scrubber.
 */
export function prepareCliError(
  event: ErrorEvent,
  hint: EventHint | undefined,
  meta: {
    readonly service: string;
    readonly component: CliComponent;
    readonly operation?: string | undefined;
  },
): ErrorEvent {
  const existingTags =
    event.tags === undefined ? {} : stripArgFields(event.tags);
  event.tags = {
    service: meta.service,
    component: meta.component,
    ...(meta.operation === undefined ? {} : { operation: meta.operation }),
    ...existingTags,
  };
  if (event.extra !== undefined) {
    event.extra = stripArgFields(event.extra);
  }
  if (event.contexts !== undefined) {
    event.contexts = Object.fromEntries(
      Object.entries(event.contexts).flatMap(([key, value]) => {
        if (value === undefined || ARG_KEY_PATTERN.test(key)) return [];
        return [[key, stripArgFields(value)]];
      }),
    );
  }
  return prepareServerError(event, hint);
}

/**
 * Initialize error reporting for a CLI, local daemon, or scheduled script.
 * Returns `false` when no Errors DSN is configured so local invocations
 * remain zero-overhead.
 */
export function initCliErrorReporting(
  options: CliErrorReportingOptions,
): boolean {
  const env = options.env ?? Bun.env;
  const dsn = resolveErrorsDsn(env);
  if (dsn === undefined) return false;
  if (cliReportingDsn !== undefined) {
    return cliReportingDsn === dsn;
  }
  const component = options.component ?? "cli";
  const operation =
    options.operation === undefined
      ? undefined
      : safeCliOperation(options.operation, component);
  init({
    ...reportingServerOptions({
      dsn,
      environment: options.environment ?? env["ENVIRONMENT"] ?? "local",
      release: options.release ?? env["VERSION"],
    }),
    beforeSend: (event, hint) =>
      prepareCliError(event, hint, {
        service: options.service,
        component,
        operation,
      }),
  });
  cliReportingDsn = dsn;
  return true;
}

/**
 * Report a crash or daemon failure to Errors. Usage errors are silently
 * skipped, and argument keys are stripped from context.
 */
export function reportCliError(
  error: unknown,
  context: ErrorContext = {},
  options: Pick<CliErrorReportingOptions, "isUsageError" | "capture"> = {},
): boolean {
  const checkUsage = options.isUsageError ?? isUsageError;
  if (checkUsage(error)) return false;
  const cleanContext = stripArgFields(context);
  if (options.capture !== undefined) {
    options.capture(error, cleanContext);
    return true;
  }
  if (cliReportingDsn === undefined) return false;
  captureException(error, { tags: cleanContext });
  return true;
}

export async function flushCliErrors(timeoutMs = 1500): Promise<void> {
  if (cliReportingDsn !== undefined) {
    await flush(timeoutMs);
  }
}

/**
 * Run a CLI, daemon, or scheduled script with crash reporting. Reports
 * unexpected crashes and daemon failures (never CLI arguments and never usage
 * errors), flushes before exit, and rethrows so exit codes stay unchanged.
 */
export async function runCliWithErrorReporting<T>(
  options: CliErrorReportingOptions,
  run: () => Promise<T> | T,
): Promise<T> {
  const component = options.component ?? "cli";
  const operation =
    options.operation === undefined
      ? undefined
      : safeCliOperation(options.operation, component);
  if (options.capture === undefined) {
    initCliErrorReporting(options);
  }
  try {
    return await run();
  } catch (error: unknown) {
    const reported = reportCliError(
      error,
      {
        service: options.service,
        component,
        ...(operation === undefined ? {} : { operation }),
      },
      {
        isUsageError: options.isUsageError,
        capture: options.capture,
      },
    );
    if (reported) {
      await (options.flush ?? flushCliErrors)();
    }
    throw error;
  }
}

export type DaemonErrorReporter = {
  readonly init: (operation?: string) => boolean;
  readonly report: (error: unknown, operation: string) => boolean;
  readonly onError: (error: unknown, phase: string) => void;
  readonly flush: () => Promise<void>;
  readonly run: <T>(operation: string, fn: () => Promise<T> | T) => Promise<T>;
};

/** Compact bound reporter for local daemons (keeps caller boilerplate minimal). */
export function createDaemonErrorReporter(
  service: string,
): DaemonErrorReporter {
  return {
    init: (operation = "serve") =>
      initCliErrorReporting({ service, component: "daemon", operation }),
    report: (error, operation) =>
      reportCliError(error, { service, component: "daemon", operation }),
    onError: (error, phase) => {
      reportCliError(error, { service, component: "daemon", operation: phase });
    },
    flush: () => flushCliErrors(),
    run: (operation, fn) =>
      runCliWithErrorReporting({ service, component: "daemon", operation }, fn),
  };
}
