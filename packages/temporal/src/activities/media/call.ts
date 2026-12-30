import { ApplicationFailure, Context } from "@temporalio/activity";
import { CancelledFailure } from "@temporalio/common";
import { IntegrationError } from "@shepherdjerred/media/integrations/http";
import { z } from "zod";
import { withActivityHeartbeat } from "#activities/activity-heartbeat.ts";
import { withSafeCause } from "./failure-cause.ts";

/** Keep generic Media failures free of provider URLs, queries and credentials. */
export async function mediaCall<T>(
  work: () => Promise<T>,
  operation?: "refresh_catalog",
): Promise<T> {
  try {
    assertMediaActive();
    const result = await withActivityHeartbeat(
      Context.current(),
      () => work(),
      {
        stage: operation ?? "media",
      },
    );
    assertMediaActive();
    return result;
  } catch (error) {
    if (error instanceof CancelledFailure) throw error;
    if (Context.current().cancellationSignal.aborted)
      throw new CancelledFailure("Media Activity cancelled");
    const failure =
      operation === "refresh_catalog"
        ? catalogFailure(error)
        : ApplicationFailure.create({
            message:
              "Media Activity failed; inspect sanitized operation status",
            type: "MediaActivityFailure",
          });
    throw withSafeCause(failure, error);
  }
}

/** Never forward provider text, request details, Prisma exceptions or the underlying cause. */
function catalogFailure(error: unknown) {
  const message = "Catalog refresh failed";
  if (error instanceof IntegrationError && error.service === "tmdb") {
    if (error.kind === "rate-limited") {
      const seconds = error.retryAfterSeconds ?? 0;
      return ApplicationFailure.create({
        message,
        type: "CatalogRateLimited",
        nonRetryable: seconds > 1800,
        ...(seconds > 30 && seconds <= 1800
          ? { nextRetryDelay: seconds * 1000 }
          : {}),
      });
    }
    if (error.kind === "authentication")
      return ApplicationFailure.nonRetryable(message, "CatalogAuthentication");
    if (error.kind === "invalid-response")
      return ApplicationFailure.nonRetryable(message, "CatalogInvalidResponse");
    if (error.kind === "unavailable")
      return ApplicationFailure.create({ message, type: "CatalogUnavailable" });
  }
  const database = z
    .object({
      code: z.enum(["P2024", "P2028", "P2034", "P1001", "P1002", "P1017"]),
    })
    .safeParse(error);
  return ApplicationFailure.create({
    message,
    type: database.success
      ? "CatalogDatabaseUnavailable"
      : "CatalogActivityFailure",
  });
}

function assertMediaActive() {
  if (Context.current().cancellationSignal.aborted)
    throw new CancelledFailure("Media Activity cancelled");
}
