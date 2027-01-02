import { context, trace, TraceFlags } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createLogger, type LogLevel, type LogRecord } from "../src/logger.ts";

const FIXED_TIME = new Date("2026-04-01T12:00:00.000Z");

describe("createLogger", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    context.disable();
  });

  test("emits JSON lines with timestamp, level, service, msg, and structured fields", () => {
    const written: { line: string; level: LogLevel }[] = [];
    const logger = createLogger({
      service: "finance",
      now: () => FIXED_TIME,
      write: (line, level) => {
        written.push({ line, level });
      },
    });

    logger.debug("debug event", { step: 1 });
    logger.info("server listening", { port: 8080 });
    logger.warn("slow query", { durationMs: 420 });
    logger.error("request failed", { status: 500 });

    expect(written).toHaveLength(4);
    expect(written.map((item) => item.level)).toEqual([
      "debug",
      "info",
      "warn",
      "error",
    ]);
    expect(JSON.parse(written[1]?.line ?? "{}")).toEqual({
      timestamp: "2026-04-01T12:00:00.000Z",
      level: "info",
      service: "finance",
      msg: "server listening",
      port: 8080,
    });
  });

  test("correlates active OpenTelemetry span into trace_id and span_id", () => {
    const manager = new AsyncLocalStorageContextManager().enable();
    context.setGlobalContextManager(manager);

    const written: string[] = [];
    const records: LogRecord[] = [];
    const logger = createLogger({
      service: "tracker",
      now: () => FIXED_TIME,
      write: (line) => {
        written.push(line);
      },
      onLog: (record) => {
        records.push(record);
      },
    });

    const spanContext = {
      traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
      spanId: "00f067aa0ba902b7",
      traceFlags: TraceFlags.SAMPLED,
    };
    const activeCtx = trace.setSpanContext(context.active(), spanContext);

    context.with(activeCtx, () => {
      logger.info("issue created", { issueKey: "AI-42" });
    });

    expect(written).toHaveLength(1);
    expect(JSON.parse(written[0] ?? "{}")).toEqual({
      timestamp: "2026-04-01T12:00:00.000Z",
      level: "info",
      service: "tracker",
      msg: "issue created",
      trace_id: "4bf92f3577b34da6a3ce929d0e0e4736",
      span_id: "00f067aa0ba902b7",
      issueKey: "AI-42",
    });
    expect(records).toEqual([
      {
        timestamp: "2026-04-01T12:00:00.000Z",
        level: "info",
        service: "tracker",
        msg: "issue created",
        trace_id: "4bf92f3577b34da6a3ce929d0e0e4736",
        span_id: "00f067aa0ba902b7",
        fields: { issueKey: "AI-42" },
      },
    ]);
  });

  test("omits trace_id and span_id when no valid span is active", () => {
    const written: string[] = [];
    const logger = createLogger({
      service: "golink",
      now: () => FIXED_TIME,
      write: (line) => {
        written.push(line);
      },
    });

    logger.info("no active span");

    const parsed: Record<string, unknown> = JSON.parse(written[0] ?? "{}");
    expect(parsed["trace_id"]).toBeUndefined();
    expect(parsed["span_id"]).toBeUndefined();
  });

  test("supports child loggers with module names and structured bindings", () => {
    const written: string[] = [];
    const records: LogRecord[] = [];
    const root = createLogger({
      service: "streambot",
      bindings: { env: "prod" },
      now: () => FIXED_TIME,
      write: (line) => {
        written.push(line);
      },
      onLog: (record) => {
        records.push(record);
      },
    });

    const moduleChild = root.child("voice").child("capture");
    const boundChild = moduleChild.child({ guildId: "g-1" });
    boundChild.info("capture started", { captureId: "c-9" });

    expect(JSON.parse(written[0] ?? "{}")).toEqual({
      timestamp: "2026-04-01T12:00:00.000Z",
      level: "info",
      service: "streambot",
      module: "voice:capture",
      msg: "capture started",
      env: "prod",
      guildId: "g-1",
      captureId: "c-9",
    });
    expect(records[0]?.module).toBe("voice:capture");
  });

  test("filters log entries below configured minimum level", () => {
    const written: string[] = [];
    const logger = createLogger({
      service: "errors",
      level: "warn",
      now: () => FIXED_TIME,
      write: (line) => {
        written.push(line);
      },
    });

    logger.debug("ignored debug");
    logger.info("ignored info");
    logger.warn("kept warn");
    logger.error("kept error");

    expect(written).toHaveLength(2);
    expect(JSON.parse(written[0] ?? "{}")).toMatchObject({
      level: "warn",
      msg: "kept warn",
    });
    expect(JSON.parse(written[1] ?? "{}")).toMatchObject({
      level: "error",
      msg: "kept error",
    });
  });

  test("sanitizes sensitive keys, binaries, errors, bigints, undefined, and circular references", () => {
    const written: string[] = [];
    const logger = createLogger({
      service: "mailbox",
      now: () => FIXED_TIME,
      write: (line) => {
        written.push(line);
      },
    });

    const circular: Record<string, unknown> = { label: "loop" };
    circular["self"] = circular;

    const errWithStack = new Error("boom");
    const errWithoutStack = new Error("no stack");
    delete errWithoutStack.stack;

    logger.error("sync failed", {
      authorization: "Bearer secret-123",
      apiKey: "sk-live",
      nested: { password: "pw", token: "tok", keep: "ok", skip: undefined },
      bytes: new Uint8Array([1, 2, 3]),
      buffer: new ArrayBuffer(4),
      items: [new Uint8Array([9]), "plain"],
      err: errWithStack,
      errWithoutStack,
      count: 42n,
      circular,
      ignored: undefined,
      // Reserved fields cannot be overwritten by user fields.
      service: "spoofed",
      level: "debug",
    });

    const parsed: Record<string, unknown> = JSON.parse(written[0] ?? "{}");
    expect(parsed["service"]).toBe("mailbox");
    expect(parsed["level"]).toBe("error");
    expect(parsed["authorization"]).toBe("[redacted]");
    expect(parsed["apiKey"]).toBe("[redacted]");
    expect(parsed["nested"]).toEqual({
      password: "[redacted]",
      token: "[redacted]",
      keep: "ok",
    });
    expect(parsed["bytes"]).toBe("[binary omitted]");
    expect(parsed["buffer"]).toBe("[binary omitted]");
    expect(parsed["items"]).toEqual(["[binary omitted]", "plain"]);
    expect(parsed["err"]).toMatchObject({ name: "Error", message: "boom" });
    expect(parsed["errWithoutStack"]).toEqual({
      name: "Error",
      message: "no stack",
    });
    expect(parsed["count"]).toBe("42");
    expect(parsed["circular"]).toEqual({ label: "loop", self: "[circular]" });
    expect("ignored" in parsed).toBe(false);
  });

  test("writes debug/info to process.stdout and warn/error to process.stderr by default", () => {
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      stdoutChunks.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      stderrChunks.push(String(chunk));
      return true;
    });

    const logger = createLogger({ service: "antispam" });
    logger.info("started");
    logger.warn("retrying");
    logger.error("failed");

    expect(stdoutChunks).toHaveLength(1);
    expect(stderrChunks).toHaveLength(2);
    expect(JSON.parse(stdoutChunks[0] ?? "{}")).toMatchObject({
      level: "info",
      service: "antispam",
      msg: "started",
    });
    expect(JSON.parse(stderrChunks[0] ?? "{}")).toMatchObject({
      level: "warn",
      service: "antispam",
      msg: "retrying",
    });
    expect(JSON.parse(stderrChunks[1] ?? "{}")).toMatchObject({
      level: "error",
      service: "antispam",
      msg: "failed",
    });
  });

  test("redacts api_key/api-key but not unrelated keys, omits undefined nested fields, and excludes absent optional keys on onLog", () => {
    const records: Record<string, unknown>[] = [];
    const logger = createLogger({
      service: "otel-test",
      write: () => {},
      onLog: (record) => {
        records.push(record as unknown as Record<string, unknown>);
      },
    });

    const err = new Error("stackless");
    delete err.stack;
    logger.info("check", {
      api_key: "secret-1",
      "api-key": "secret-2",
      apiXkey: "public-value",
      nested: { kept: 1, dropped: undefined },
      err,
    });

    expect(records).toHaveLength(1);
    const record = records[0] ?? {};
    expect("module" in record).toBe(false);
    expect("trace_id" in record).toBe(false);
    expect(record["fields"]).toEqual({
      api_key: "[redacted]",
      "api-key": "[redacted]",
      apiXkey: "public-value",
      nested: { kept: 1 },
      err: { name: "Error", message: "stackless" },
    });
  });
});
