import type { TaskChoice } from "@shepherdjerred/iris-protocol/permissions";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { signWithPasskey } from "#src/features/approvals/passkey.ts";
import { announceStatus } from "#src/sync/announcer.ts";
import { isIrisApp, triggerHaptic } from "#src/sync/ios-bridge.ts";
import { useTRPC, useTRPCClient } from "#src/sync/trpc.ts";

export type TaskAnswer =
  | { readonly type: "deny"; readonly taskId: string }
  | {
      readonly type: "approve";
      readonly taskId: string;
      readonly choice: TaskChoice;
    };

export function useTaskApproval() {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (answer: TaskAnswer) => {
      const { taskId } = answer;
      if (answer.type === "deny") {
        await client.approvals.deny.mutate({ taskId });
        return;
      }
      const { choice } = answer;
      const challenge = await client.approvals.start.mutate({ taskId, choice });
      await client.approvals.verify.mutate({
        taskId,
        choice,
        challengeId: challenge.challengeId,
        response: await signWithPasskey(challenge),
      });
    },
    onSuccess: (_data, answer) => {
      if (isIrisApp()) triggerHaptic("medium");
      announceStatus(answer.type === "deny" ? "Denied." : "Approved.");
    },
    // A task that expired or was answered elsewhere should disappear too.
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: trpc.approvals.listPending.queryKey(),
        }),
        queryClient.invalidateQueries({
          queryKey: trpc.approvals.listPermissions.queryKey(),
        }),
      ]);
    },
  });
}
