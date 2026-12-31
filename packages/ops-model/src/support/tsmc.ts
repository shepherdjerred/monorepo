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
  operation: z.enum(["intake", "import", "erase", "staff"]),
}).strict();

export const tsmcProdSurvival = {
  environment: "prod",
  server: "survival",
  credentialEnv: {
    intake: "SUPPORT_TSMC_SURVIVAL_PROD_INTAKE_TOKEN",
    import: "SUPPORT_TSMC_SURVIVAL_PROD_IMPORT_TOKEN",
    erase: "SUPPORT_TSMC_SURVIVAL_PROD_ERASE_TOKEN",
    staff: "SUPPORT_TSMC_SURVIVAL_PROD_STAFF_TOKEN",
  },
} as const;

export const tsmcProdSurvivalOperations = [
  "intake",
  "import",
  "erase",
  "staff",
] as const;

export function tsmcHistoryScope(
  { environment, server }: TsmcHistoryScope,
  operation: z.output<typeof TsmcCredentialGrantSchema>["operation"] = "import",
): string {
  return `support:${operation}:tsmc:${environment}:${server}`;
}
