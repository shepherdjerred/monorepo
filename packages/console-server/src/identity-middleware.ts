import {
  createRepeatingFailureReporter,
  reportRejectedMachine,
  type ErrorContext,
} from "@shepherdjerred/bugsink-config/server";
import type { Context, Hono } from "hono";
import {
  peerAddressOf,
  setConsoleVariable,
  type ConsoleEnv,
  type ConsoleVariables,
} from "./context.ts";
import type { ReportError } from "./error-reporting.ts";
import {
  IdentityRejectedError,
  resolveIdentity,
  type ConsoleIdentity,
  type IdentityScheme,
} from "./identity.ts";

/** Install lazy per-request identity resolution and once-per-failure reporting. */
export function installIdentityMiddleware<
  TExtraVariables extends Record<string, unknown> = ConsoleVariables,
>(options: {
  readonly app: Hono<ConsoleEnv<TExtraVariables>>;
  readonly service: string;
  readonly schemes: readonly IdentityScheme[];
  readonly reportError: ReportError;
  readonly requestContext: (
    c: Context<ConsoleEnv<TExtraVariables>>,
  ) => ErrorContext;
}): (
  error: IdentityRejectedError,
  c: Context<ConsoleEnv<TExtraVariables>>,
) => void {
  const { app, service, schemes, reportError, requestContext } = options;
  const reportRepeating = createRepeatingFailureReporter({
    report: reportError,
  });
  const reportIdentityFailure = (
    error: IdentityRejectedError,
    c: Context<ConsoleEnv<TExtraVariables>>,
  ): void => {
    if (error.reported) return;
    if (error.status === 503) {
      reportError(error, { ...requestContext(c), operation: "identity" });
    } else if (c.req.header("authorization") === undefined) {
      return;
    } else {
      reportRejectedMachine(
        { ...requestContext(c), service, operation: "machine-auth" },
        reportRepeating,
      );
    }
    error.reported = true;
  };

  app.use(async (c, next) => {
    let pending: Promise<ConsoleIdentity> | undefined;
    setConsoleVariable(c, "identity", async () => {
      pending ??= (async () => {
        try {
          return await resolveIdentity(schemes, {
            request: c.req.raw,
            peerAddress: peerAddressOf(c),
          });
        } catch (error) {
          if (error instanceof IdentityRejectedError)
            reportIdentityFailure(error, c);
          throw error;
        }
      })();
      return pending;
    });
    await next();
  });

  return reportIdentityFailure;
}
