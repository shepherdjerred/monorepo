import { z } from "zod";

export const WorkerRoleSchema = z.enum([
  "all",
  "agent",
  "billing",
  "control",
  "delivery",
  "delivery-platform",
  "delivery-workflows",
  "etcd-backup",
  "glitter",
  "glitter-context",
  "discord-archive",
  "home",
  "infra",
  "maintenance",
  "media-network",
  "media-files",
  "monarch",
  "finance",
  "repo",
  "merge",
  "renovate-proposal",
  "reports",
  "promotion",
  "scout",
  "streambot",
  "support-github",
  "workflows",
]);

export type WorkerRole = z.infer<typeof WorkerRoleSchema>;

export function parseWorkerRole(value: string | undefined): WorkerRole {
  return WorkerRoleSchema.parse(value);
}

export function workerRoleRunsAgent(role: WorkerRole): boolean {
  return role === "all" || role === "agent";
}

export function workerRoleRunsGlitter(role: WorkerRole): boolean {
  return role === "all" || role === "glitter";
}

export function workerRoleRunsMaintenance(role: WorkerRole): boolean {
  return role === "all" || role === "maintenance";
}
