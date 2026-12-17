import type { forumBundlePolicy } from "@shepherdjerred/ops-model/forum-bundle-policy.ts";

/** Reads the Forum bundle policy committed at a trusted repository revision. */
export type ForumPolicyReader = (
  revision: string,
) => Promise<typeof forumBundlePolicy>;
