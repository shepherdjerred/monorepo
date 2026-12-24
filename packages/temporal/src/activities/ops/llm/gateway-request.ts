import { Context } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import { z } from "zod";

const BootstrapSchema = z.object({
  LLM_GATEWAY_URL: z.url(),
  LLM_GATEWAY_BATCH_RECONCILE_TOKEN: z.string().trim().min(1),
});

/**
 * POST to an internal LLM gateway route with the batch reconciliation token.
 * `failure` names the failure types, `<failure>Configuration` and
 * `<failure>Authorization`, that a retry cannot fix.
 */
export async function postToLlmGateway(options: {
  readonly path: string;
  readonly failure: string;
  readonly timeoutMs: number;
  readonly body?: unknown;
}): Promise<unknown> {
  const bootstrap = BootstrapSchema.safeParse(Bun.env);
  if (!bootstrap.success) {
    throw ApplicationFailure.nonRetryable(
      "The LLM gateway endpoint or reconciliation credential is missing",
      `${options.failure}Configuration`,
    );
  }
  const response = await fetch(
    new URL(options.path, bootstrap.data.LLM_GATEWAY_URL),
    {
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: `Bearer ${bootstrap.data.LLM_GATEWAY_BATCH_RECONCILE_TOKEN}`,
        ...(options.body === undefined
          ? {}
          : { "Content-Type": "application/json" }),
      },
      ...(options.body === undefined
        ? {}
        : { body: JSON.stringify(options.body) }),
      signal: AbortSignal.any([
        Context.current().cancellationSignal,
        AbortSignal.timeout(options.timeoutMs),
      ]),
    },
  );
  if (!response.ok) {
    const message = `LLM gateway ${options.path} returned HTTP ${String(response.status)}`;
    if (response.status === 401 || response.status === 403) {
      throw ApplicationFailure.nonRetryable(
        message,
        `${options.failure}Authorization`,
      );
    }
    throw new Error(message);
  }
  return await response.json();
}
