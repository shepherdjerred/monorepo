import { z } from "zod";
import rawSiteRoutes from "./site-routes.json" with { type: "json" };

const DefaultTrackerSchema = z.object({ defaultTrackerUrl: z.url() });
export const DEFAULT_TRACKER_URL =
  DefaultTrackerSchema.parse(rawSiteRoutes).defaultTrackerUrl;
export const DEFAULT_ACTOR_KEY = "human:jerred";
export const DEFAULT_ACTOR_NAME = "Jerred";
export const DEFAULT_TEAM_KEY = "AI";
export const DEFAULT_FEEDBACK_LABEL = "browser-feedback";

export const IssueKindSchema = z.enum([
  "bug",
  "improvement",
  "feature",
  "ops",
  "research",
]);
export type IssueKind = z.infer<typeof IssueKindSchema>;

export const UrgencySchema = z.enum(["high", "medium", "low"]);
export type Urgency = z.infer<typeof UrgencySchema>;

export const CaptureModeSchema = z.enum([
  "text",
  "screenshot-page",
  "screenshot-area",
]);
export type CaptureMode = z.infer<typeof CaptureModeSchema>;

export const ConsoleLevelSchema = z.enum([
  "log",
  "info",
  "warn",
  "error",
  "debug",
  "exception",
  "rejection",
]);

export const ConsoleEntrySchema = z.object({
  timestamp: z.string(),
  level: ConsoleLevelSchema,
  message: z.string(),
  stack: z.string().optional(),
  source: z.string().optional(),
});
export type ConsoleEntry = z.infer<typeof ConsoleEntrySchema>;

export const NetworkEntrySourceSchema = z.enum([
  "webRequest",
  "fetch",
  "xhr",
  "performance",
]);

export const NetworkEntrySchema = z.object({
  id: z.string(),
  timestamp: z.string(),
  url: z.string(),
  method: z.string(),
  statusCode: z.number().int().nullable(),
  statusText: z.string().optional(),
  type: z.string(),
  durationMs: z.number().nonnegative().optional(),
  error: z.string().optional(),
  failed: z.boolean(),
  responseSnippet: z.string().optional(),
  initiator: z.string().optional(),
  source: NetworkEntrySourceSchema,
});
export type NetworkEntry = z.infer<typeof NetworkEntrySchema>;

export const RectSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number().nonnegative(),
  height: z.number().nonnegative(),
});
export type Rect = z.infer<typeof RectSchema>;

export const PointSchema = z.object({
  x: z.number(),
  y: z.number(),
});

export const ElementContextSchema = z.object({
  selector: z.string(),
  tagName: z.string(),
  id: z.string().optional(),
  testId: z.string().optional(),
  role: z.string().optional(),
  ariaLabel: z.string().optional(),
  textSnippet: z.string().optional(),
  rect: RectSchema.optional(),
  clickPoint: PointSchema.optional(),
});
export type ElementContext = z.infer<typeof ElementContextSchema>;

export const PageContextSchema = z.object({
  url: z.string(),
  title: z.string(),
  viewport: z.object({
    width: z.number().nonnegative(),
    height: z.number().nonnegative(),
  }),
  devicePixelRatio: z.number().positive(),
  scroll: PointSchema,
  userAgent: z.string(),
  colorScheme: z.enum(["light", "dark"]),
  timezone: z.string(),
  capturedAt: z.string(),
  clickedElement: ElementContextSchema.optional(),
});
export type PageContext = z.infer<typeof PageContextSchema>;

export const TraceBundleSchema = z.object({
  version: z.literal(1),
  capturedAt: z.string(),
  page: PageContextSchema,
  console: z.array(ConsoleEntrySchema),
  network: z.array(NetworkEntrySchema),
});
export type TraceBundle = z.infer<typeof TraceBundleSchema>;

export const NormalizedPointSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
});
export type NormalizedPoint = z.infer<typeof NormalizedPointSchema>;

export const NormalizedRectSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  width: z.number().min(0).max(1),
  height: z.number().min(0).max(1),
});
export type NormalizedRect = z.infer<typeof NormalizedRectSchema>;

export const AnnotationToolSchema = z.enum([
  "pin",
  "arrow",
  "rect",
  "freehand",
  "text",
  "blur",
]);
export type AnnotationTool = z.infer<typeof AnnotationToolSchema>;

export const AnnotationSchema = z.discriminatedUnion("type", [
  z.object({
    id: z.string(),
    type: z.literal("pin"),
    number: z.number().int().positive(),
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    color: z.string(),
    note: z.string(),
  }),
  z.object({
    id: z.string(),
    type: z.literal("arrow"),
    start: NormalizedPointSchema,
    end: NormalizedPointSchema,
    color: z.string(),
    strokeWidth: z.number().positive(),
  }),
  z.object({
    id: z.string(),
    type: z.literal("rect"),
    rect: NormalizedRectSchema,
    color: z.string(),
    strokeWidth: z.number().positive(),
  }),
  z.object({
    id: z.string(),
    type: z.literal("freehand"),
    points: z.array(NormalizedPointSchema).min(1),
    color: z.string(),
    strokeWidth: z.number().positive(),
  }),
  z.object({
    id: z.string(),
    type: z.literal("text"),
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    color: z.string(),
    text: z.string(),
    fontSize: z.number().positive(),
  }),
  z.object({
    id: z.string(),
    type: z.literal("blur"),
    rect: NormalizedRectSchema,
  }),
]);
export type Annotation = z.infer<typeof AnnotationSchema>;

export const CustomRouteRuleSchema = z.object({
  pattern: z.string().trim().min(1).max(200),
  projectSlug: z
    .string()
    .trim()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u),
});
export type CustomRouteRule = z.infer<typeof CustomRouteRuleSchema>;

export const ExtensionSettingsSchema = z.object({
  trackerUrl: z.url().default(DEFAULT_TRACKER_URL),
  actorKey: z
    .string()
    .regex(/^[a-z0-9][a-z0-9._-]*:\S+$/u)
    .default(DEFAULT_ACTOR_KEY),
  actorName: z.string().trim().min(1).max(200).default(DEFAULT_ACTOR_NAME),
  teamKey: z
    .string()
    .regex(/^[A-Z][A-Z0-9]*$/u)
    .default(DEFAULT_TEAM_KEY),
  defaultLabel: z.string().trim().max(200).default(DEFAULT_FEEDBACK_LABEL),
  customRoutes: z.array(CustomRouteRuleSchema).default([]),
});
export type ExtensionSettings = z.infer<typeof ExtensionSettingsSchema>;

export const DEFAULT_SETTINGS: ExtensionSettings =
  ExtensionSettingsSchema.parse({});

export const TrackerProjectSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  color: z.string(),
  archivedAt: z.string().nullable().optional(),
});
export type TrackerProject = z.infer<typeof TrackerProjectSchema>;

export const TrackerLabelSchema = z.object({
  id: z.string(),
  teamId: z.string(),
  name: z.string(),
  color: z.string(),
});

export const TrackerBootstrapCacheSchema = z.object({
  fetchedAt: z.string(),
  trackerUrl: z.string(),
  projects: z.array(TrackerProjectSchema),
  labels: z.array(TrackerLabelSchema),
});
export type TrackerBootstrapCache = z.infer<typeof TrackerBootstrapCacheSchema>;

export const RecentSubmissionSchema = z.object({
  identifier: z.string(),
  title: z.string(),
  pageUrl: z.string(),
  issueUrl: z.string(),
  projectSlug: z.string().nullable(),
  createdAt: z.string(),
  mode: CaptureModeSchema,
});
export type RecentSubmission = z.infer<typeof RecentSubmissionSchema>;

export const FeedbackCaptureFieldsSchema = z.object({
  mode: CaptureModeSchema,
  kind: IssueKindSchema,
  urgency: UrgencySchema.nullable(),
  projectSlug: z.string().nullable(),
  includeScreenshot: z.boolean(),
  includeConsole: z.boolean(),
  includeNetwork: z.boolean(),
  includePageContext: z.boolean(),
  screenshotDataUrl: z.string().optional(),
  annotations: z.array(AnnotationSchema),
  trace: TraceBundleSchema,
});

export const FeedbackDraftSchema = FeedbackCaptureFieldsSchema.extend({
  id: z.string(),
  createdAt: z.string(),
  title: z.string(),
  comment: z.string(),
  lastError: z.string().optional(),
});
export type FeedbackDraft = z.infer<typeof FeedbackDraftSchema>;
