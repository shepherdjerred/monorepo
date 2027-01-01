export const STORAGE_KEYS = {
  settings: "bf.settings.v1",
  bootstrapCache: "bf.bootstrap.v1",
  recentSubmissions: "bf.recent.v1",
  drafts: "bf.drafts.v1",
} as const;

export const MAX_RECENT_SUBMISSIONS = 25;
export const MAX_SAVED_DRAFTS = 20;
export const BOOTSTRAP_CACHE_TTL_MS = 5 * 60 * 1000;

export const PAGE_HOOK_REQUEST_EVENT = "bf:page-hook:request";
export const PAGE_HOOK_RESPONSE_EVENT = "bf:page-hook:response";
export const OVERLAY_MOUNT_EVENT = "bf:overlay:open";
