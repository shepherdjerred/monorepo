import { isSpanContextValid, trace } from "@opentelemetry/api";

export type LogLevel = "debug" | "info" | "warn" | "error";

export type LogFields = Readonly<Record<string, unknown>>;

export type LogRecord = {
  readonly timestamp: string;
  readonly level: LogLevel;
  readonly service: string;
  readonly module?: string | undefined;
  readonly msg: string;
  readonly trace_id?: string | undefined;
  readonly span_id?: string | undefined;
  readonly fields: LogFields;
};

export type LoggerWriter = (line: string, level: LogLevel) => void;

export type LoggerOptions = {
  /** Logical service name emitted as `service` on every JSON log line. */
  readonly service: string;
  /** Optional component/module name emitted as `module` when set. */
  readonly module?: string | undefined;
  /** Static structured fields merged onto every log line from this logger and its children. */
  readonly bindings?: LogFields | undefined;
  /** Minimum log level to emit. Defaults to `"debug"`. */
  readonly level?: LogLevel | undefined;
  /** Custom line writer. Defaults to `process.stdout` for debug/info and `process.stderr` for warn/error. */
  readonly write?: LoggerWriter | undefined;
  /** Optional clock override for deterministic tests. */
  readonly now?: (() => Date) | undefined;
  /** Optional observer invoked after field sanitization (for example, an OTLP log bridge). */
  readonly onLog?: ((record: LogRecord) => void) | undefined;
};

export type StructuredLogger = {
  readonly debug: (msg: string, fields?: LogFields) => void;
  readonly info: (msg: string, fields?: LogFields) => void;
  readonly warn: (msg: string, fields?: LogFields) => void;
  readonly error: (msg: string, fields?: LogFields) => void;
  readonly child: (bindingsOrModule: string | LogFields) => StructuredLogger;
};

const LEVEL_PRIORITY: Readonly<Record<LogLevel, number>> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const SENSITIVE_KEY_PATTERN =
  /authorization|password|secret|token|api[_-]?key/iu;

function sanitizeValue(
  key: string,
  value: unknown,
  seen: WeakSet<object>,
): unknown {
  if (SENSITIVE_KEY_PATTERN.test(key)) {
    return "[redacted]";
  }
  if (value instanceof Uint8Array || value instanceof ArrayBuffer) {
    return "[binary omitted]";
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message,
      ...(value.stack === undefined ? {} : { stack: value.stack }),
    };
  }
  if (typeof value === "bigint") {
    return String(value);
  }
  if (value !== null && typeof value === "object") {
    if (seen.has(value)) {
      return "[circular]";
    }
    seen.add(value);
    if (Array.isArray(value)) {
      return value.map((item) => sanitizeValue(key, item, seen));
    }
    const sanitized: Record<string, unknown> = {};
    for (const [childKey, childValue] of Object.entries(value)) {
      if (childValue !== undefined) {
        sanitized[childKey] = sanitizeValue(childKey, childValue, seen);
      }
    }
    return sanitized;
  }
  return value;
}

function sanitizeFields(fields: LogFields): Record<string, unknown> {
  const seen = new WeakSet<object>();
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) {
      sanitized[key] = sanitizeValue(key, value, seen);
    }
  }
  return sanitized;
}

function defaultWrite(line: string, level: LogLevel): void {
  const stream =
    level === "warn" || level === "error" ? process.stderr : process.stdout;
  stream.write(`${line}\n`);
}

function defaultNow(): Date {
  return new Date();
}

/**
 * Create an OpenTelemetry-correlated structured JSON logger.
 *
 * Writes one JSON line per log entry with `timestamp`, `level`, `service`,
 * `msg`, optional `module`, active `trace_id`/`span_id` (when a valid OTel
 * span is active), and sanitized structured fields.
 */
export function createLogger(options: LoggerOptions): StructuredLogger {
  const minLevel = options.level ?? "debug";
  const minPriority = LEVEL_PRIORITY[minLevel];
  const writer = options.write ?? defaultWrite;
  const now = options.now ?? defaultNow;
  const baseBindings = options.bindings ?? {};

  function emit(level: LogLevel, msg: string, fields?: LogFields): void {
    if (LEVEL_PRIORITY[level] < minPriority) {
      return;
    }

    const merged: Record<string, unknown> = { ...baseBindings, ...fields };
    const sanitized = sanitizeFields(merged);
    const timestamp = now().toISOString();
    const spanContext = trace.getActiveSpan()?.spanContext();
    const hasValidSpan =
      spanContext !== undefined && isSpanContextValid(spanContext);

    const entry: Record<string, unknown> = {
      timestamp,
      level,
      service: options.service,
      ...(options.module === undefined ? {} : { module: options.module }),
      msg,
      ...(hasValidSpan
        ? { trace_id: spanContext.traceId, span_id: spanContext.spanId }
        : {}),
    };
    for (const [key, value] of Object.entries(sanitized)) {
      if (!(key in entry)) {
        entry[key] = value;
      }
    }

    writer(JSON.stringify(entry), level);

    if (options.onLog !== undefined) {
      options.onLog({
        timestamp,
        level,
        service: options.service,
        ...(options.module === undefined ? {} : { module: options.module }),
        msg,
        ...(hasValidSpan
          ? { trace_id: spanContext.traceId, span_id: spanContext.spanId }
          : {}),
        fields: sanitized,
      });
    }
  }

  return {
    debug: (msg, fields) => {
      emit("debug", msg, fields);
    },
    info: (msg, fields) => {
      emit("info", msg, fields);
    },
    warn: (msg, fields) => {
      emit("warn", msg, fields);
    },
    error: (msg, fields) => {
      emit("error", msg, fields);
    },
    child: (bindingsOrModule) => {
      if (typeof bindingsOrModule === "string") {
        const nextModule =
          options.module === undefined
            ? bindingsOrModule
            : `${options.module}:${bindingsOrModule}`;
        return createLogger({
          ...options,
          module: nextModule,
          bindings: baseBindings,
        });
      }
      return createLogger({
        ...options,
        bindings: { ...baseBindings, ...bindingsOrModule },
      });
    },
  };
}
