import { z } from "zod";
import type { LocalSessionRecord } from "./state.ts";

export const LocalTerminalIdSchema = z.string().regex(/^t[a-z0-9]+$/u);

export const AgentUsageLimitSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  usedPercent: z.number().nonnegative().optional(),
  resetsAt: z.number().int().positive().optional(),
});

export const AgentUsageSchema = z.object({
  provider: z.string().min(1),
  sessionId: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  effort: z.string().min(1).optional(),
  modelSource: z.enum(["live", "launch"]).optional(),
  effortSource: z.enum(["live", "launch"]).optional(),
  contextUsedPercent: z.number().min(0).max(100).optional(),
  costUsd: z.number().nonnegative().optional(),
  costKind: z.enum(["provider-estimate", "api-equivalent"]).optional(),
  costScope: z.enum(["session", "process"]).optional(),
  accountLabel: z.string().min(1).optional(),
  limits: z.array(AgentUsageLimitSchema).optional(),
});

export type AgentUsage = z.infer<typeof AgentUsageSchema>;
export type AgentUsageLimit = z.infer<typeof AgentUsageLimitSchema>;

export type ProcessTreeEntry = {
  readonly pid: number;
  readonly ppid: number;
  readonly pgid: number;
};

export type ProcessTreeSnapshot = ReadonlyMap<number, ProcessTreeEntry>;

export type AgentUsageInput = {
  provider: string;
  id: string;
  argv: readonly string[];
  cwd?: string | undefined;
  home: string;
  launchId?: string | undefined;
  identity?: LocalSessionRecord | undefined;
  sessionId?: string | undefined;
  createdMs?: number | undefined;
  pid?: number | undefined;
  foregroundPid?: number | undefined;
  processes?: ProcessTreeSnapshot | undefined;
};
