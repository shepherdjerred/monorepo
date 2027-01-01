import { z } from "zod";
import {
  CaptureModeSchema,
  ConsoleEntrySchema,
  ElementContextSchema,
  ExtensionSettingsSchema,
  FeedbackCaptureFieldsSchema,
  FeedbackDraftSchema,
  NetworkEntrySchema,
  PageContextSchema,
  RecentSubmissionSchema,
  TraceBundleSchema,
  TrackerBootstrapCacheSchema,
} from "#domain/schemas.ts";

export const PageHookSnapshotSchema = z.object({
  console: z.array(ConsoleEntrySchema),
  network: z.array(NetworkEntrySchema),
});

export const ContentSnapshotSchema = z.object({
  page: PageContextSchema,
  console: z.array(ConsoleEntrySchema),
  network: z.array(NetworkEntrySchema),
  clickedElement: ElementContextSchema.optional(),
});
export type ContentSnapshot = z.infer<typeof ContentSnapshotSchema>;

export const SubmitFeedbackRequestSchema = FeedbackCaptureFieldsSchema.extend({
  type: z.literal("bf:submit"),
  draftId: z.string().optional(),
  title: z.string().min(1).max(500),
  comment: z.string().max(1_000_000),
  annotatedScreenshotDataUrl: z.string().optional(),
});
export type SubmitFeedbackRequest = z.infer<typeof SubmitFeedbackRequestSchema>;

export const SaveDraftRequestSchema = z.object({
  type: z.literal("bf:save-draft"),
  draft: FeedbackDraftSchema,
});

export const BackgroundRequestSchema = z.discriminatedUnion("type", [
  SubmitFeedbackRequestSchema,
  SaveDraftRequestSchema,
  z.object({
    type: z.literal("bf:capture-visible"),
  }),
  z.object({
    type: z.literal("bf:get-bootstrap"),
    forceRefresh: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("bf:get-state"),
  }),
  z.object({
    type: z.literal("bf:trigger-capture"),
    mode: CaptureModeSchema,
  }),
  z.object({
    type: z.literal("bf:delete-draft"),
    draftId: z.string(),
  }),
  z.object({
    type: z.literal("bf:retry-draft"),
    draftId: z.string(),
  }),
  z.object({
    type: z.literal("bf:save-settings"),
    settings: ExtensionSettingsSchema,
  }),
  z.object({
    type: z.literal("bf:test-connection"),
    trackerUrl: z.string(),
  }),
]);
export type BackgroundRequest = z.infer<typeof BackgroundRequestSchema>;

export const OverlayOpenPayloadSchema = z.object({
  type: z.literal("bf:open-overlay"),
  mode: CaptureModeSchema,
  screenshotDataUrl: z.string().optional(),
  trace: TraceBundleSchema,
  suggestedProjectSlug: z.string().nullable(),
  settings: ExtensionSettingsSchema,
  bootstrap: TrackerBootstrapCacheSchema.nullable(),
  trackerReachable: z.boolean(),
});
export type OverlayOpenPayload = z.infer<typeof OverlayOpenPayloadSchema>;

export const ContentScriptMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("bf:collect-snapshot") }),
  OverlayOpenPayloadSchema,
]);

export const SubmitResultSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    submission: RecentSubmissionSchema,
    warning: z.string().optional(),
  }),
  z.object({
    ok: z.literal(false),
    error: z.string(),
    offline: z.boolean(),
    savedDraftId: z.string().optional(),
  }),
]);
export type SubmitResult = z.infer<typeof SubmitResultSchema>;

export const ExtensionStateSnapshotSchema = z.object({
  settings: ExtensionSettingsSchema,
  bootstrap: TrackerBootstrapCacheSchema.nullable(),
  trackerReachable: z.boolean(),
  recent: z.array(RecentSubmissionSchema),
  drafts: z.array(FeedbackDraftSchema),
});
export type ExtensionStateSnapshot = z.infer<
  typeof ExtensionStateSnapshotSchema
>;
