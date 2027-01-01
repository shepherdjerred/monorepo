import { z } from "zod";

export const ApprovalKindSchema = z.enum([
  "credential_exec",
  "credential_browser_fill",
  "send_imessage",
  "send_email",
  "obsidian_write",
  "tracker_write",
  "ha_call",
  "mc_command",
  "discord_write",
  "forum_write",
  "site_access",
  "guard_update",
  "vault_login",
  "vault_card",
  "vault_identity",
]);
export type ApprovalKind = z.infer<typeof ApprovalKindSchema>;
