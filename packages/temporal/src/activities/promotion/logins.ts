import { z } from "zod/v4";

export const PromotionLoginsSchema = z.record(
  z.string(),
  z.strictObject({
    username: z.string().min(1),
    email: z.email().optional(),
    password: z.string().min(1),
    hosts: z.array(z.string().min(1)).min(1).optional(),
    otp: z.string().min(1).optional(),
    session: z.string().regex(/^\S+$/).optional(),
  }),
);
export type PromotionLogins = z.infer<typeof PromotionLoginsSchema>;

export function parsePromotionLogins(raw: string): PromotionLogins {
  return PromotionLoginsSchema.parse(JSON.parse(raw));
}
