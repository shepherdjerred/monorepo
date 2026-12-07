import { z } from "zod";
import {
  AgentKeySchema,
  AgentMetadataSchema,
} from "@shepherdjerred/agent-identity/schema";

export const ActorMetadataSchema = AgentMetadataSchema.extend({});
export const ActorSchema = z.strictObject({
  key: AgentKeySchema,
  kind: z.enum(["human", "agent", "runner"]),
  name: z.string().trim().min(1).max(200),
  metadata: ActorMetadataSchema.default({}),
});
export type ActorEnvelope = z.infer<typeof ActorSchema>;
