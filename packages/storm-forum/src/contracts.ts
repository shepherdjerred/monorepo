import { z } from "zod";

export type ForumStage = "beta" | "prod";

const Slug = z.string().regex(/^[a-z0-9-]{1,64}$/);
const NonBlank = z.string().regex(/\S/);

/**
 * One keyed forum announcement. `key` is the idempotency receipt: publishing
 * the same key again returns the recorded thread instead of posting twice.
 * `node` is a managed forum key from `config/forum.json` (for example `news`).
 */
export const ForumAnnouncementSchema = z.strictObject({
  key: Slug,
  title: NonBlank.max(150),
  message: NonBlank,
  node: Slug,
  authorId: z.number().int().positive(),
});
export type ForumAnnouncement = z.infer<typeof ForumAnnouncementSchema>;

/** `storm:announce --publish --json` receipt. */
export const ForumAnnouncementResultSchema = z.strictObject({
  status: z.enum(["created", "existing"]),
  threadId: z.number().int().positive(),
  url: z.url(),
});
export type ForumAnnouncementResult = z.infer<
  typeof ForumAnnouncementResultSchema
>;

export type StormForumActivities = {
  maintainStormForum: () => Promise<void>;
  importStormForumErrors: () => Promise<void>;
  publishForumAnnouncement: (
    announcement: ForumAnnouncement,
  ) => Promise<ForumAnnouncementResult>;
};
