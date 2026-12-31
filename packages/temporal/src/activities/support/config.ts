import { z } from "zod";

const CredentialSchema = z.object({
  SUPPORT_MODERATION_ORIGIN: z.httpUrl(),
  SUPPORT_MODERATION_WORKER_TOKEN: z.string().min(32),
});

export function supportModerationCredentials() {
  return CredentialSchema.parse(Bun.env);
}
