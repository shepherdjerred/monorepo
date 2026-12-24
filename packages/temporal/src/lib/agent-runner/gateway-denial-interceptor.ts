import { ApplicationFailure } from "@temporalio/common";
import type { ActivityInterceptorsFactory } from "@temporalio/worker";
import { gatewayDenialFrom } from "@shepherdjerred/llm-runtime/gateway-denial";

export const GATEWAY_DENIAL_FAILURE_TYPE = "LlmGatewayModelDenied";

/**
 * A model that the workload's key does not allow fails the same way every
 * time, so end the Activity instead of retrying it, and lead with the message
 * that names the workload and the model.
 */
export async function failOnGatewayDenial(
  operation: () => Promise<unknown>,
): Promise<unknown> {
  try {
    return await operation();
  } catch (error: unknown) {
    if (error instanceof ApplicationFailure && error.nonRetryable === true) {
      throw error;
    }
    const denial = gatewayDenialFrom(error);
    if (denial === undefined) throw error;
    throw ApplicationFailure.create({
      message: denial.message,
      type: GATEWAY_DENIAL_FAILURE_TYPE,
      nonRetryable: true,
    });
  }
}

export const gatewayDenialInterceptor: ActivityInterceptorsFactory = () => ({
  inbound: {
    execute: async (input, next) =>
      await failOnGatewayDenial(() => next(input)),
  },
});
