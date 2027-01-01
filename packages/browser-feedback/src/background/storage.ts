import {
  DEFAULT_SETTINGS,
  ExtensionSettingsSchema,
  FeedbackDraftSchema,
  RecentSubmissionSchema,
  TrackerBootstrapCacheSchema,
  type ExtensionSettings,
  type FeedbackDraft,
  type RecentSubmission,
  type TrackerBootstrapCache,
} from "#domain/schemas.ts";
import {
  MAX_RECENT_SUBMISSIONS,
  MAX_SAVED_DRAFTS,
  STORAGE_KEYS,
} from "#shared/storage-keys.ts";
import { z } from "zod";

export async function loadSettings(): Promise<ExtensionSettings> {
  const raw = await chrome.storage.local.get(STORAGE_KEYS.settings);
  const parsed = ExtensionSettingsSchema.safeParse(raw[STORAGE_KEYS.settings]);
  return parsed.success ? parsed.data : DEFAULT_SETTINGS;
}

export async function saveSettings(
  settings: ExtensionSettings,
): Promise<ExtensionSettings> {
  const valid = ExtensionSettingsSchema.parse(settings);
  await chrome.storage.local.set({ [STORAGE_KEYS.settings]: valid });
  return valid;
}

export async function loadBootstrapCache(): Promise<TrackerBootstrapCache | null> {
  const raw = await chrome.storage.local.get(STORAGE_KEYS.bootstrapCache);
  const parsed = TrackerBootstrapCacheSchema.safeParse(
    raw[STORAGE_KEYS.bootstrapCache],
  );
  return parsed.success ? parsed.data : null;
}

export async function saveBootstrapCache(
  cache: TrackerBootstrapCache,
): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.bootstrapCache]: cache });
}

export async function loadRecentSubmissions(): Promise<RecentSubmission[]> {
  const raw = await chrome.storage.local.get(STORAGE_KEYS.recentSubmissions);
  const parsed = z
    .array(RecentSubmissionSchema)
    .safeParse(raw[STORAGE_KEYS.recentSubmissions]);
  return parsed.success ? parsed.data : [];
}

export async function recordRecentSubmission(
  submission: RecentSubmission,
): Promise<RecentSubmission[]> {
  const existing = await loadRecentSubmissions();
  const next = [
    submission,
    ...existing.filter((item) => item.identifier !== submission.identifier),
  ].slice(0, MAX_RECENT_SUBMISSIONS);
  await chrome.storage.local.set({ [STORAGE_KEYS.recentSubmissions]: next });
  return next;
}

export async function loadDrafts(): Promise<FeedbackDraft[]> {
  const raw = await chrome.storage.local.get(STORAGE_KEYS.drafts);
  const parsed = z
    .array(FeedbackDraftSchema)
    .safeParse(raw[STORAGE_KEYS.drafts]);
  return parsed.success ? parsed.data : [];
}

export async function upsertDraft(
  draft: FeedbackDraft,
): Promise<FeedbackDraft[]> {
  const existing = await loadDrafts();
  const next = [
    draft,
    ...existing.filter((item) => item.id !== draft.id),
  ].slice(0, MAX_SAVED_DRAFTS);
  await chrome.storage.local.set({ [STORAGE_KEYS.drafts]: next });
  return next;
}

export async function deleteDraft(draftId: string): Promise<FeedbackDraft[]> {
  const existing = await loadDrafts();
  const next = existing.filter((item) => item.id !== draftId);
  await chrome.storage.local.set({ [STORAGE_KEYS.drafts]: next });
  return next;
}
