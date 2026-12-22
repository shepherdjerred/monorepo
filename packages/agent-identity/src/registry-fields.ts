import { z } from "zod";
import { AgentKeySchema } from "./schema.ts";

export const PARSED_AGENT_TARGET_VARIANTS = [
  z.strictObject({ kind: z.literal("tracker_issue"), refId: z.string() }),
  z.strictObject({ kind: z.literal("forum_post"), refId: z.string() }),
  z.strictObject({ kind: z.literal("incident"), refId: z.string() }),
  z.strictObject({
    kind: z.literal("pr"),
    refId: z.string(),
    repo: z.string().nullable(),
    prNumber: z.number().int().positive(),
  }),
  z.strictObject({
    kind: z.literal("hc_address"),
    hcAddress: z.string(),
    coreId: z.string().nullable(),
    terminalId: z.string().nullable(),
  }),
  z.strictObject({
    kind: z.literal("worktree"),
    hostname: z.string(),
    path: z.string(),
  }),
  z.strictObject({ kind: z.literal("agent_key"), agentKey: AgentKeySchema }),
  z.strictObject({ kind: z.literal("query"), query: z.string() }),
] as const;
