import {
  createMailSender,
  MailCallError,
  type MailSender,
} from "@shepherdjerred/mail/sender";
import { endpoint, IntegrationError, type FetchTransport } from "./http.ts";

export type MediaMailConfig = {
  readonly baseUrl: string;
  readonly token: string;
};

/**
 * The mail submission API's typed client over Media's transport: the same
 * endpoint validation (no credentials, query or fragment in the base URL) and
 * no redirect following as every other Media integration.
 */
export function mediaMailSender(
  config: MediaMailConfig,
  transport: FetchTransport = fetch,
): MailSender {
  return createMailSender({
    baseUrl: endpoint(config.baseUrl, "").href,
    token: config.token,
    fetch: async (input, init) =>
      transport(new URL(input instanceof Request ? input.url : input), {
        ...init,
        redirect: "manual",
      }),
  });
}

/**
 * A sender failure as Media's integration failure. Response bodies and
 * causes stay out, as `IntegrationError` requires. A send with no answer, or
 * an answer that is not a refusal, has an unknown outcome; a read is simply
 * unavailable.
 */
export function mailIntegrationError(
  error: unknown,
  operation: "send" | "read",
): IntegrationError {
  if (!(error instanceof MailCallError)) {
    return new IntegrationError(
      "mail",
      operation === "send" ? "outcome-unknown" : "unavailable",
    );
  }
  switch (error.kind) {
    case "invalid": {
      return new IntegrationError("mail", "interaction-required", 400);
    }
    case "unauthorized":
    case "forbidden": {
      return new IntegrationError("mail", "authentication", error.status);
    }
    case "rate-limited": {
      return new IntegrationError("mail", "rate-limited", error.status);
    }
    case "not-found":
    case "failed":
    case "unreachable": {
      return new IntegrationError(
        "mail",
        operation === "send" ? "outcome-unknown" : "unavailable",
        error.status,
      );
    }
  }
}
