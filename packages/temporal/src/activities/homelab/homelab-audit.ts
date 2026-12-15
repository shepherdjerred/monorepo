import { synthesizeHomelabAuditEvidence } from "./homelab-audit-synthesis.ts";

export type HomelabAuditActivities = typeof homelabAuditActivities;

export const homelabAuditActivities = {
  synthesizeHomelabAuditEvidence,
};
