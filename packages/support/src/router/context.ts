import type { ConsoleTRPCContext } from "@shepherdjerred/console-server";
import { TRPCError } from "@trpc/server";
import type { Environment } from "@shepherdjerred/ops-model/support/contract.ts";
import type { CodeDraftGenerator } from "#code-drafts/generate.ts";
import type { SupportStore } from "#src/store/index.ts";
import { SupportStoreError } from "#src/store/primitives.ts";

export type Context = ConsoleTRPCContext & {
  readonly request: Request;
  readonly store: SupportStore;
  readonly repliesEnabled: () => Promise<boolean>;
  readonly codeDrafts?: CodeDraftGenerator | undefined;
  readonly codeDraftsEnabled: () => Promise<boolean>;
  readonly missingScoutCredentials: (environment: Environment) => string[];
};

export async function perform<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof SupportStoreError) {
      throw new TRPCError({ code: error.code, message: error.message });
    }
    // Driver errors can contain SQL, connection details or support content.
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "Support storage operation failed",
    });
  }
}
