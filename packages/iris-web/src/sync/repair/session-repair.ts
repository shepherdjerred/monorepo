import type { QueryClient } from "@tanstack/react-query";
import {
  countSessionTabs,
  StreamRepair,
  type RepairDetail,
} from "#src/sync/repair/stream-repair.ts";
import type { SessionStreamStore } from "#src/sync/stream-store.ts";
import type { useTRPC, useTRPCClient } from "#src/sync/trpc.ts";

/** Connect a chat's stream repair to the daemon and the query cache. */
export function startSessionRepair(options: {
  readonly sessionId: string;
  readonly store: SessionStreamStore;
  readonly trpc: ReturnType<typeof useTRPC>;
  readonly client: ReturnType<typeof useTRPCClient>;
  readonly queryClient: QueryClient;
}): StreamRepair {
  const { sessionId, store, trpc, client, queryClient } = options;
  const sendReport = async (detail: RepairDetail): Promise<void> => {
    try {
      await client.sessions.reportStreamRepair.mutate({
        ...detail,
        sessionId,
        tabs: await countSessionTabs(sessionId),
        userAgent: navigator.userAgent.slice(0, 400),
      });
    } catch (error) {
      console.warn("Could not report a stream repair", error);
    }
  };
  return new StreamRepair({
    store,
    fetchSnapshot: async () => {
      const data = await client.sessions.get.query({ sessionId });
      queryClient.setQueryData(trpc.sessions.get.queryKey({ sessionId }), data);
      return { ...data, activeStreamId: data.session.activeStreamId };
    },
    report: (detail) => void sendReport(detail),
  });
}
