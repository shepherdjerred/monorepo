import {
  AgentsRegistryError,
  type AgentsRegistryCallOptions,
} from "@shepherdjerred/agent-identity/client";
import {
  AckWakeupInputSchema,
  AckWakeupOutputSchema,
  ClaimPendingWakeupsInputSchema,
  ClaimPendingWakeupsOutputSchema,
  EnqueueWakeupInputSchema,
  EnqueueWakeupOutputSchema,
  ListWakeupsInputSchema,
  ListWakeupsOutputSchema,
  type AckWakeupInput,
  type AckWakeupOutput,
  type ClaimPendingWakeupsInput,
  type ClaimPendingWakeupsOutput,
  type EnqueueWakeupInput,
  type EnqueueWakeupOutput,
  type ListWakeupsInput,
  type ListWakeupsOutput,
} from "@shepherdjerred/agent-identity/wakeup-contract";
import type { z } from "zod";

type CallSpec<TInput, TOutput> = {
  readonly method: "GET" | "POST";
  readonly procedure: string;
  readonly inputSchema: z.ZodType<TInput>;
  readonly outputSchema: z.ZodType<TOutput>;
  readonly rawInput: TInput;
  readonly options?: AgentsRegistryCallOptions | undefined;
};

type CallInvoker = <TInput, TOutput>(
  spec: CallSpec<TInput, TOutput>,
) => Promise<TOutput>;

export function createWakeupClientMethods(invoke: CallInvoker) {
  return {
    enqueueWakeup: (
      input: EnqueueWakeupInput,
      options?: AgentsRegistryCallOptions,
    ): Promise<EnqueueWakeupOutput> =>
      invoke({
        method: "POST",
        procedure: "wakeups.enqueue",
        inputSchema: EnqueueWakeupInputSchema,
        outputSchema: EnqueueWakeupOutputSchema,
        rawInput: input,
        options,
      }),
    claimPendingWakeups: (
      input: ClaimPendingWakeupsInput,
      options?: AgentsRegistryCallOptions,
    ): Promise<ClaimPendingWakeupsOutput> =>
      invoke({
        method: "POST",
        procedure: "wakeups.claimPending",
        inputSchema: ClaimPendingWakeupsInputSchema,
        outputSchema: ClaimPendingWakeupsOutputSchema,
        rawInput: input,
        options,
      }),
    ackWakeup: (
      input: AckWakeupInput,
      options?: AgentsRegistryCallOptions,
    ): Promise<AckWakeupOutput> =>
      invoke({
        method: "POST",
        procedure: "wakeups.ack",
        inputSchema: AckWakeupInputSchema,
        outputSchema: AckWakeupOutputSchema,
        rawInput: input,
        options,
      }),
    listWakeups: (
      input?: ListWakeupsInput,
      options?: AgentsRegistryCallOptions,
    ): Promise<ListWakeupsOutput> =>
      invoke({
        method: "GET",
        procedure: "wakeups.list",
        inputSchema: ListWakeupsInputSchema.optional(),
        outputSchema: ListWakeupsOutputSchema,
        rawInput: input,
        options,
      }),
  };
}

export function parseAgentsClientOutput<T>(
  procedure: string,
  url: string,
  data: unknown,
  schema: z.ZodType<T>,
): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    throw new AgentsRegistryError(
      "invalid_response",
      `Invalid response payload from ${procedure}: ${parsed.error.message}`,
      { procedure, url, cause: parsed.error },
    );
  }
  return parsed.data;
}
