import { EnvironmentSchema } from "@shepherdjerred/ops-model/support/contract.ts";
import { z } from "zod";

export const TsmcHistoryScopeSchema = z.object({
  environment: EnvironmentSchema,
  server: z.string().regex(/^[a-z0-9-]{1,32}$/u),
});
export type TsmcHistoryScope = z.infer<typeof TsmcHistoryScopeSchema>;

export function tsmcHistoryScope(
  { environment, server }: TsmcHistoryScope,
  operation: "import" | "erase" = "import",
): string {
  return `support:${operation}:tsmc:${environment}:${server}`;
}
