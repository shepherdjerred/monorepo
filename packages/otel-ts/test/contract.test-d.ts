/**
 * Compile-time contract type pins for `@shepherdjerred/otel-ts`.
 *
 * Executed by `bunx turbo run typecheck --filter=@shepherdjerred/otel-ts`
 * (`tsrs --noEmit`). Pins both the root tracing entrypoint and `./logger`.
 */

import { assertType, expectTypeOf } from "vitest";
import {
  initOtelTracing,
  normalizeOtlpTraceUrl,
  resolveOtlpEndpoint,
  type OtelResourceAttributes,
  type OtelSdkFactory,
  type OtelSdkLike,
  type OtelTracingHandle,
  type OtelTracingOptions,
} from "@shepherdjerred/otel-ts";
import {
  createLogger,
  type LogFields,
  type LoggerOptions,
  type LoggerWriter,
  type LogLevel,
  type LogRecord,
  type StructuredLogger,
} from "@shepherdjerred/otel-ts/logger";

export function assertOtelTracingContracts(): void {
  expectTypeOf(resolveOtlpEndpoint).returns.toEqualTypeOf<string | undefined>();
  expectTypeOf(normalizeOtlpTraceUrl).parameters.toEqualTypeOf<
    [endpoint: string]
  >();
  expectTypeOf(normalizeOtlpTraceUrl).returns.toEqualTypeOf<string>();

  expectTypeOf<typeof initOtelTracing>().toEqualTypeOf<
    (
      options: OtelTracingOptions,
      createSdk?: OtelSdkFactory,
    ) => OtelTracingHandle
  >();

  expectTypeOf<OtelTracingHandle["shutdown"]>().toEqualTypeOf<
    () => Promise<void>
  >();
  expectTypeOf<OtelTracingHandle["traceUrl"]>().toEqualTypeOf<
    string | undefined
  >();
  expectTypeOf<OtelResourceAttributes>().toEqualTypeOf<
    Readonly<Record<string, string | number | boolean>>
  >();
  expectTypeOf<OtelSdkLike["shutdown"]>().toEqualTypeOf<() => Promise<void>>();
}

export function assertLoggerContracts(): void {
  expectTypeOf<LogLevel>().toEqualTypeOf<"debug" | "info" | "warn" | "error">();
  expectTypeOf<LogFields>().toEqualTypeOf<Readonly<Record<string, unknown>>>();
  expectTypeOf<LoggerWriter>().toEqualTypeOf<
    (line: string, level: LogLevel) => void
  >();

  expectTypeOf(createLogger).parameters.toEqualTypeOf<
    [options: LoggerOptions]
  >();
  expectTypeOf(createLogger).returns.toEqualTypeOf<StructuredLogger>();

  expectTypeOf<StructuredLogger["child"]>().toEqualTypeOf<
    (bindingsOrModule: string | LogFields) => StructuredLogger
  >();
  expectTypeOf<LogRecord["level"]>().toEqualTypeOf<LogLevel>();
  expectTypeOf<LogRecord["fields"]>().toEqualTypeOf<LogFields>();
}

export function assertInvalidOtelInputsRejected(
  handle: OtelTracingHandle,
): void {
  // @ts-expect-error — serviceName is required in initOtelTracing
  initOtelTracing({ endpoint: "http://alloy:4318" });

  // @ts-expect-error — OtelResourceAttributes only allows scalar primitives
  assertType<OtelResourceAttributes>({ nested: { foo: "bar" } });

  // @ts-expect-error — OtelTracingHandle.enabled is readonly
  handle.enabled = false;

  // @ts-expect-error — normalizeOtlpTraceUrl requires a string
  normalizeOtlpTraceUrl(4318);

  // @ts-expect-error — LogLevel rejects "trace"
  assertType<LogLevel>("trace");

  // @ts-expect-error — createLogger requires service
  createLogger({ level: "info" });
}
