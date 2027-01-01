/**
 * Compile-time contract type pins for `@shepherdjerred/errors-config`.
 *
 * Executed by `bunx turbo run typecheck --filter=@shepherdjerred/errors-config`
 * (`tsrs --noEmit`). Pins the root, `./server`, `./ssrf`, and `./scrub` public
 * contracts and verifies invalid options are rejected at compile time.
 */

import { assertType, expectTypeOf } from "vitest";
import {
  errorsBrowserOptions,
  errorsDataCollection,
} from "@shepherdjerred/errors-config";
import {
  isSecretKey,
  removeCredentials,
  scrubErrorEvent,
  scrubText,
  scrubValue,
} from "@shepherdjerred/errors-config/scrub";
import {
  createRepeatingFailureReporter,
  errorsServerOptions,
  parseErrorsDsn,
  reportingServerOptions,
  resolveErrorsDsn,
  resolveTemporalErrorsDsn,
  sendErrorCheckIn,
  type ErrorCheckInOptions,
  type ParsedErrorsDsn,
  type RepeatingFailureContext,
  type ReportRepeatingFailure,
} from "@shepherdjerred/errors-config/server";
import {
  assertPublicHostnameResolves,
  safeFetch,
  validatePublicUrl,
  type SafeFetchOptions,
  type SafeFetchResult,
  type SsrfBlockedError,
  type SsrfFetchResult,
  type ValidatePublicUrlOptions,
} from "@shepherdjerred/errors-config/ssrf";

export function assertBrowserAndServerContracts(): void {
  const browserOpts = errorsBrowserOptions({
    dsn: "https://key@errors.example/1",
    environment: "production",
    release: "1.0.0",
  });
  expectTypeOf(browserOpts.attachStacktrace).toEqualTypeOf<false>();
  expectTypeOf(browserOpts.sendClientReports).toEqualTypeOf<false>();
  expectTypeOf(browserOpts.release).toEqualTypeOf<string | undefined>();
  expectTypeOf(errorsDataCollection).toBeFunction();

  expectTypeOf(resolveErrorsDsn).returns.toEqualTypeOf<string | undefined>();
  expectTypeOf(resolveTemporalErrorsDsn).returns.toEqualTypeOf<
    string | undefined
  >();
  expectTypeOf(parseErrorsDsn).returns.toEqualTypeOf<ParsedErrorsDsn | null>();
  expectTypeOf(sendErrorCheckIn).returns.toEqualTypeOf<Promise<boolean>>();
  expectTypeOf(
    createRepeatingFailureReporter,
  ).returns.toEqualTypeOf<ReportRepeatingFailure>();

  const serverOpts = errorsServerOptions({
    dsn: undefined,
    environment: "production",
    release: undefined,
  });
  expectTypeOf(serverOpts.debug).toEqualTypeOf<false>();
  expectTypeOf(serverOpts.attachStacktrace).toEqualTypeOf<false>();
  expectTypeOf(serverOpts.sendClientReports).toEqualTypeOf<false>();

  const reportingOpts = reportingServerOptions({
    dsn: undefined,
    environment: "production",
    release: undefined,
  });
  expectTypeOf(reportingOpts.enableOpenTelemetrySetup).toEqualTypeOf<false>();
}

export function assertSsrfAndScrubContracts(): void {
  expectTypeOf(validatePublicUrl).returns.toEqualTypeOf<URL>();
  expectTypeOf(assertPublicHostnameResolves).returns.toEqualTypeOf<
    Promise<void>
  >();
  expectTypeOf(safeFetch).returns.toEqualTypeOf<Promise<SafeFetchResult>>();
  expectTypeOf<SsrfBlockedError["name"]>().toEqualTypeOf<"SsrfBlockedError">();
  expectTypeOf<SsrfFetchResult["contentType"]>().toEqualTypeOf<string | null>();

  expectTypeOf(isSecretKey).returns.toEqualTypeOf<boolean>();
  expectTypeOf(scrubText).returns.toEqualTypeOf<string>();
  expectTypeOf(removeCredentials).returns.toEqualTypeOf<string>();
  expectTypeOf(scrubValue).returns.toEqualTypeOf<unknown>();
  expectTypeOf(scrubErrorEvent).toBeFunction();
}

export function assertInvalidErrorsConfigInputsRejected(): void {
  // @ts-expect-error — environment is required in errorsBrowserOptions
  errorsBrowserOptions({
    dsn: "https://key@errors.example/1",
    release: "1.0.0",
  });

  // @ts-expect-error — parseErrorsDsn requires a string DSN
  parseErrorsDsn(123);

  // @ts-expect-error — ErrorCheckInOptions requires component
  assertType<ErrorCheckInOptions>({ dsn: undefined, release: undefined });

  // @ts-expect-error — RepeatingFailureContext requires operation
  assertType<RepeatingFailureContext>({ service: "hub" });

  // @ts-expect-error — ValidatePublicUrlOptions only allows http: and https:
  assertType<ValidatePublicUrlOptions>({ allowedProtocols: ["ftp:"] });

  // @ts-expect-error — SafeFetchOptions onExceed must be "throw" | "truncate"
  assertType<SafeFetchOptions>({ onExceed: "ignore" });
}
