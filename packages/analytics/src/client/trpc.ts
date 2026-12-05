import {
  createConsoleTRPCClient,
  createConsoleTRPCReact,
} from "@shepherdjerred/console-client";
import { TRPCClientError } from "@trpc/client";
import { z } from "zod";
import type { AppRouter } from "#shared/trpc-contract.ts";

export const { TRPCProvider, useTRPC } = createConsoleTRPCReact<AppRouter>();
export const createAnalyticsTRPCClient = () =>
  createConsoleTRPCClient<AppRouter>();

const ZodFieldErrorsSchema = z
  .object({
    zodError: z
      .object({ fieldErrors: z.record(z.string(), z.array(z.string())) })
      .nullish(),
  })
  .transform((d) =>
    Object.values(d.zodError?.fieldErrors ?? {})
      .flat()
      .join(" "),
  );

/** Human-readable error message from a tRPC or network failure. */
export function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof TRPCClientError) {
    const fieldMessage = ZodFieldErrorsSchema.safeParse(error.data);
    if (fieldMessage.success && fieldMessage.data.length > 0) {
      return fieldMessage.data;
    }
  }
  if (error instanceof Error) {
    const trimmed = error.message.trim();
    if (trimmed.length > 0) return trimmed;
  }
  return fallback;
}
