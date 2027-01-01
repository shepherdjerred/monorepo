import {
  TaskChoiceSchema,
  VerifyTaskInputSchema,
} from "@shepherdjerred/iris-protocol/permissions";
import { z } from "zod";
import { irisTrpc as t } from "#src/server/router-helpers.ts";

const TaskIdSchema = z.string().min(1).max(100);

/**
 * Passes the page's approvals to the vault and back. Nothing here can approve
 * anything: the vault checks the passkey against the exact task and choice.
 */
export function createApprovalsRouter() {
  return t.router({
    listPending: t.procedure.query(({ ctx }) =>
      ctx.broker.permissions.listPendingTasks(),
    ),
    start: t.procedure
      .input(z.object({ taskId: TaskIdSchema, choice: TaskChoiceSchema }))
      .mutation(({ ctx, input }) =>
        ctx.broker.permissions.vault.startPasskey(input.taskId, input.choice),
      ),
    verify: t.procedure
      .input(VerifyTaskInputSchema)
      .mutation(({ ctx, input }) =>
        ctx.broker.permissions.vault.verifyTask(input),
      ),
    deny: t.procedure
      .input(z.object({ taskId: TaskIdSchema }))
      .mutation(({ ctx, input }) =>
        ctx.broker.permissions.vault.denyTask(input.taskId),
      ),
    listPermissions: t.procedure.query(({ ctx }) =>
      ctx.broker.permissions.vault.listPermissions(),
    ),
    revoke: t.procedure
      .input(z.object({ permissionId: TaskIdSchema }))
      .mutation(async ({ ctx, input }) => {
        await ctx.broker.permissions.vault.revokePermission(input.permissionId);
        return { ok: true };
      }),
  });
}
