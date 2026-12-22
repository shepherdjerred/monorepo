import { z } from "zod";

export const NotificationPreferencesSchema = z.object({
  email: z.email().nullable(),
  emailVerified: z.boolean(),
  discordLinked: z.boolean(),
  discordAvailable: z.boolean(),
  inAppEnabled: z.boolean().default(true),
  emailEnabled: z.boolean(),
  discordEnabled: z.boolean(),
  upgrades: z.boolean(),
  removalCompleted: z.boolean(),
  subtitlesReady: z.boolean().default(true),
  issues: z.boolean().default(true),
  requestStalled: z.boolean().default(true),
  newRequests: z.boolean().default(false),
  version: z.number().int(),
});

export const UpdateNotificationPreferencesSchema = z
  .object({
    inAppEnabled: z.boolean().optional(),
    emailEnabled: z.boolean(),
    discordEnabled: z.boolean(),
    upgrades: z.boolean(),
    removalCompleted: z.boolean(),
    subtitlesReady: z.boolean().optional(),
    issues: z.boolean().optional(),
    requestStalled: z.boolean().optional(),
    newRequests: z.boolean().optional(),
    expectedVersion: z.number().int().nonnegative(),
  })
  .strict();

export type NotificationPreferences = z.output<
  typeof NotificationPreferencesSchema
>;
export type UpdateNotificationPreferences = z.output<
  typeof UpdateNotificationPreferencesSchema
>;
