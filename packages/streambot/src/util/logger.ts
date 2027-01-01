/**
 * Streambot structured logger backed by `@shepherdjerred/otel-ts/logger`,
 * emitting one OTel-correlated JSON object per line to stdout and bridging
 * sanitized records to the OpenTelemetry Logs API when enabled.
 */

import {
  logs as logsApi,
  SeverityNumber,
  type Attributes,
} from "@opentelemetry/api";
import {
  createLogger,
  type LogFields,
  type LogLevel as OtelLogLevel,
  type LogRecord,
} from "@shepherdjerred/otel-ts/logger";

export type LogLevel = "debug" | "info" | "warn" | "error";

export type LogMeta = Record<string, unknown>;

export type Logger = {
  debug: (message: string, meta?: LogMeta) => void;
  info: (message: string, meta?: LogMeta) => void;
  warn: (message: string, meta?: LogMeta) => void;
  error: (message: string, meta?: LogMeta) => void;
  child: (module: string) => Logger;
};

const severityNumbers: Record<OtelLogLevel, SeverityNumber> = {
  debug: SeverityNumber.DEBUG,
  info: SeverityNumber.INFO,
  warn: SeverityNumber.WARN,
  error: SeverityNumber.ERROR,
};

function toLogAttributes(fields: LogFields): Attributes {
  const attributes: Attributes = {};
  for (const [key, value] of Object.entries(fields)) {
    switch (typeof value) {
      case "string":
      case "number":
      case "boolean":
        attributes[key] = value;
        break;
      case "object":
        if (value !== null) attributes[key] = JSON.stringify(value);
        break;
      case "bigint":
      case "symbol":
      case "undefined":
      case "function":
        break;
    }
  }
  return attributes;
}

let emittingOtlp = false;
let otlpLogsEnabled = true;

export function setOtlpLogsEnabled(enabled: boolean): void {
  otlpLogsEnabled = enabled;
}

function emitOtlp(record: LogRecord): void {
  if (!otlpLogsEnabled || emittingOtlp) return;
  emittingOtlp = true;
  try {
    logsApi
      .getLogger(
        record.module === undefined
          ? "streambot"
          : `streambot.${record.module}`,
      )
      .emit({
        severityNumber: severityNumbers[record.level],
        severityText: record.level,
        body: record.msg,
        attributes: toLogAttributes(record.fields),
      });
  } finally {
    emittingOtlp = false;
  }
}

export const logger: Logger = createLogger({
  service: "streambot",
  write: (line) => {
    process.stdout.write(`${line}\n`);
  },
  onLog: emitOtlp,
});
