import { useMutation, useQueryClient } from "@tanstack/react-query";
import { triggerHaptic } from "#src/features/mobile/haptics.ts";
import { announceStatus } from "#src/sync/announcer.ts";
import { isIrisApp } from "#src/sync/ios-bridge.ts";
import { useTRPC, useTRPCClient } from "#src/sync/trpc.ts";

export type ApprovalActionDecision =
  | "approve_once"
  | "approve_10m"
  | "approve_chat"
  | "always_allow"
  | "deny";

export function useResolveApprovalMutation() {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: {
      readonly approvalId: string;
      readonly decision: ApprovalActionDecision;
    }) => client.approvals.resolve.mutate(input),
    onSuccess: (_data, vars) => {
      if (isIrisApp()) triggerHaptic("medium");
      announceStatus(
        `Approval ${vars.decision.replaceAll("_", " ")} recorded.`,
      );
      void queryClient.invalidateQueries({
        queryKey: trpc.approvals.listPending.queryKey(),
      });
      void queryClient.invalidateQueries({
        queryKey: trpc.approvals.listRules.queryKey(),
      });
    },
  });
}
