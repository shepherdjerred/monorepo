import {
  createConsoleTRPCClient,
  createConsoleTRPCReact,
} from "@shepherdjerred/console-client";
import { useQueryClient } from "@tanstack/react-query";
import type { AppRouter } from "#shared/trpc-contract.ts";

export const { TRPCProvider, useTRPC, useTRPCClient } =
  createConsoleTRPCReact<AppRouter>();

export function createErrorsTRPCClient() {
  return createConsoleTRPCClient<AppRouter>();
}

/**
 * After a triage change: issue lists, the overview figures and the project
 * counts (sidebar and Projects page) refetch.
 */
export function useInvalidateTriage(): () => Promise<void> {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  return async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: trpc.issues.list.pathKey() }),
      queryClient.invalidateQueries({ queryKey: trpc.overview.pathKey() }),
      queryClient.invalidateQueries({ queryKey: trpc.projects.pathKey() }),
    ]);
  };
}
