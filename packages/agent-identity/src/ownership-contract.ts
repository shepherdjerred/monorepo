import { z } from "zod";
import {
  AgentLinkSchema,
  AgentRecordSchema,
  AgentWorktreeSchema,
  LinkWithAgentSchema,
} from "./registry-contract.ts";
import {
  AgentKeySchema,
  AgentLinkKindSchema,
  AgentStatusSchema,
  AgentUsageSummarySchema,
  type AgentLinkKind,
} from "./schema.ts";

/** Link kinds returned by `agents.ownership` for an agent and its descendants. */
export const OWNERSHIP_LINK_KINDS = [
  "pr",
  "plan",
  "artifact",
  "session_archive",
] as const satisfies readonly AgentLinkKind[];
export const OwnershipLinkKindSchema = z.enum(OWNERSHIP_LINK_KINDS);
export type OwnershipLinkKind = z.infer<typeof OwnershipLinkKindSchema>;

export const AgentOwnershipWorktreeSchema = AgentWorktreeSchema.omit({
  agentKey: true,
}).extend({
  agentKey: AgentKeySchema,
});
export type AgentOwnershipWorktree = z.infer<
  typeof AgentOwnershipWorktreeSchema
>;

export const AgentOwnershipLinkSchema = AgentLinkSchema.omit({
  kind: true,
}).extend({
  kind: OwnershipLinkKindSchema,
  agentKey: AgentKeySchema,
});
export type AgentOwnershipLink = z.infer<typeof AgentOwnershipLinkSchema>;

export const AgentOwnershipOutputSchema = z.object({
  agent: AgentRecordSchema,
  root: AgentRecordSchema,
  rootLive: z.boolean(),
  children: z.array(AgentRecordSchema),
  worktrees: z.array(AgentOwnershipWorktreeSchema),
  links: z.array(AgentOwnershipLinkSchema),
  usage: AgentUsageSummarySchema.nullable().default(null),
  subtreeUsage: AgentUsageSummarySchema.nullable().default(null),
});
export type AgentOwnership = z.infer<typeof AgentOwnershipOutputSchema>;

export const ORPHAN_KINDS = ["worktree", "pr"] as const;
export const OrphanKindSchema = z.enum(ORPHAN_KINDS);
export type OrphanKind = z.infer<typeof OrphanKindSchema>;

export const WorktreeOrphanSchema = z.object({
  path: z.string(),
  hostname: z.string(),
  machineId: z.string().nullable(),
  agentKey: AgentKeySchema,
  rootKey: AgentKeySchema,
  rootStatus: AgentStatusSchema,
});
export type WorktreeOrphan = z.infer<typeof WorktreeOrphanSchema>;

export const PrOrphanSchema = z.object({
  refId: z.string(),
  title: z.string().nullable(),
  url: z.string().nullable(),
  status: z.string().nullable(),
  agentKeys: z.array(AgentKeySchema),
  rootKeys: z.array(AgentKeySchema),
});
export type PrOrphan = z.infer<typeof PrOrphanSchema>;

export const AgentOrphansInputSchema = z.strictObject({
  kind: OrphanKindSchema,
  limit: z.number().int().min(1).max(200).default(50),
});
export type AgentOrphansInput = z.input<typeof AgentOrphansInputSchema>;

export const AgentOrphansOutputSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("worktree"),
    items: z.array(WorktreeOrphanSchema),
  }),
  z.object({
    kind: z.literal("pr"),
    items: z.array(PrOrphanSchema),
  }),
]);
export type AgentOrphansOutput = z.infer<typeof AgentOrphansOutputSchema>;

export const LinksByKindInputSchema = z.strictObject({
  kind: AgentLinkKindSchema,
  refIds: z.array(z.string().trim().min(1).max(500)).max(500).optional(),
  updatedAfter: z.iso.datetime().optional(),
  limit: z.number().int().min(1).max(1000).default(500),
});
export type LinksByKindInput = z.input<typeof LinksByKindInputSchema>;

export const LinksByKindOutputSchema = z.object({
  items: z.array(LinkWithAgentSchema),
});
export type LinksByKindOutput = z.infer<typeof LinksByKindOutputSchema>;
