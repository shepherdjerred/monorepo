import { AgentProfileSchema as BaseAgentProfileSchema } from "@shepherdjerred/agent-identity/registry-contract";
import type { z } from "zod";
import { PriorityStateSchema } from "#shared/brim-contract.ts";

export * from "@shepherdjerred/agent-identity/schema";
export * from "@shepherdjerred/agent-identity/registry-contract";
export * from "#shared/brim-contract.ts";

export const AgentProfileSchema = BaseAgentProfileSchema.extend({
  priority: PriorityStateSchema.nullable(),
});
export type AgentProfile = z.infer<typeof AgentProfileSchema>;
