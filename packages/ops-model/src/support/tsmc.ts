import { z } from "zod";
import { EnvironmentSchema } from "./contract.ts";

export const TsmcHistoryScopeSchema = z.object({
  environment: EnvironmentSchema,
  server: z.string().regex(/^[a-z0-9-]{1,32}$/u),
});
export type TsmcHistoryScope = z.infer<typeof TsmcHistoryScopeSchema>;

export const TsmcCredentialGrantSchema = TsmcHistoryScopeSchema.extend({
  product: z.literal("tsmc"),
  channel: z.literal("minecraft"),
  operation: z.enum(["intake", "import", "erase"]),
}).strict();

export function tsmcHistoryScope(
  { environment, server }: TsmcHistoryScope,
  operation: z.output<typeof TsmcCredentialGrantSchema>["operation"] = "import",
): string {
  return `support:${operation}:tsmc:${environment}:${server}`;
}
