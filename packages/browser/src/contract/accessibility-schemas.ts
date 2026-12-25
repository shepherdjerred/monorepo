import { z } from "zod";
import { ProfileInfoSchema, SessionInfoSchema } from "./schemas.ts";

/** A session with every open page counted, including pages with no tab ID. */
export const SessionDetailSchema = SessionInfoSchema.extend({
  openPages: z.number().int().nonnegative(),
});
export type SessionDetail = z.infer<typeof SessionDetailSchema>;

export const ProfileDetailSchema = ProfileInfoSchema.omit({
  path: true,
}).extend({
  id: z.string().min(1),
  state: z.enum(["stopped", "starting", "running", "stopping", "deleting"]),
  /** Another browser process holds the profile's directory. */
  locked: z.boolean(),
});
export type ProfileDetail = z.infer<typeof ProfileDetailSchema>;
