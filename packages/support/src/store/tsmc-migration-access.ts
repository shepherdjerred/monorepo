import type { ConsoleIdentity } from "@shepherdjerred/console-server";
import { EnvironmentSchema } from "@shepherdjerred/ops-model/support/contract.ts";
import { z } from "zod";

export const TsmcHistoryScopeSchema = z.object({
  environment: EnvironmentSchema,
  server: z.string().regex(/^[a-z0-9-]{1,32}$/u),
});
export type TsmcHistoryScope = z.infer<typeof TsmcHistoryScopeSchema>;

export function tsmcHistoryScope({
  environment,
  server,
}: TsmcHistoryScope): string {
  return `support:import:tsmc:${environment}:${server}`;
}

export function tsmcHistoryReceiver(
  identity: ConsoleIdentity,
  scope: TsmcHistoryScope,
): string | null {
  return identity.kind === "machine" &&
    identity.scopes.includes(tsmcHistoryScope(scope))
    ? identity.id
    : null;
}
