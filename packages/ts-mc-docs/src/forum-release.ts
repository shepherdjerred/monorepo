// Use the same declarative production activation as apex ingress ownership.
export const productionForumActive = import.meta.env
  .PUBLIC_STORM_FORUM_PRODUCTION_ACTIVE;
export const forumActive = import.meta.env.DEV || productionForumActive;
export const forumUrl = import.meta.env.DEV
  ? "http://127.0.0.1:18796"
  : "https://ts-mc.net";
