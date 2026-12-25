import { z } from "zod";
import { ProfileInfoSchema, SessionInfoSchema } from "./schemas.ts";

export const AccessibilityNodeSchema = z.object({
  ref: z.string().regex(/^e\d+$/u),
  role: z.string(),
  name: z.string(),
  /** Levels below the page or scope root, counting levels that are not listed. */
  depth: z.number().int().nonnegative(),
  value: z.string().optional(),
  /** Absent for text and when the element could not be read. */
  tag: z.string().optional(),
  disabled: z.boolean().optional(),
  focused: z.boolean().optional(),
  checked: z.enum(["true", "false", "mixed"]).optional(),
  hidden: z.boolean().optional(),
  frameUrl: z.string().optional(),
  childFrameUrl: z.string().optional(),
});
export type AccessibilityNode = z.infer<typeof AccessibilityNodeSchema>;

export const AccessibilitySnapshotInputSchema = z.object({
  tabId: z.string().min(1),
  selector: z.string().min(1).max(500).optional(),
  depth: z.number().int().min(0).max(100).optional(),
});
export type AccessibilitySnapshotInput = z.infer<
  typeof AccessibilitySnapshotInputSchema
>;

const EpochSchema = z.object({
  frameId: z.string().min(1),
  loaderId: z.string().min(1),
  domEpoch: z.string().min(1),
});

const ScanFields = {
  untrustedContent: z.boolean(),
  idpiNotice: z.string(),
  idpiWarning: z.string().optional(),
};

export const AccessibilitySnapshotResultSchema = z.object({
  tabId: z.string().min(1),
  mode: z.literal("accessibility"),
  url: z.string(),
  title: z.string(),
  epoch: EpochSchema,
  /** The snapshot covers only the open modal dialog. */
  dialogScoped: z.boolean(),
  /** Frames in another process, whose content is not in `nodes`. */
  omittedFrames: z.number().int().nonnegative(),
  nodes: z.array(AccessibilityNodeSchema),
  ...ScanFields,
});
export type AccessibilitySnapshotResult = z.infer<
  typeof AccessibilitySnapshotResultSchema
>;

export const PairedCaptureResultSchema = z.object({
  tabId: z.string().min(1),
  status: z.literal("ok"),
  url: z.string(),
  title: z.string(),
  capturedAt: z.iso.datetime(),
  epoch: EpochSchema,
  pairing: z.object({
    navigated: z.literal(false),
    captureDurationMs: z.number().int().nonnegative(),
  }),
  omittedFrames: z.number().int().nonnegative(),
  ...ScanFields,
  image: z.object({
    format: z.literal("png"),
    coordinateSpace: z.literal("viewport"),
    bytes: z.number().int().positive(),
    base64: z.string().min(1),
  }),
  snapshot: z.object({
    filter: z.literal("all"),
    nodeCount: z.number().int().nonnegative(),
    nodes: z.array(AccessibilityNodeSchema),
  }),
});
export type PairedCaptureResult = z.infer<typeof PairedCaptureResultSchema>;

export const ElementStateSchema = z.object({
  visible: z.boolean(),
  /** Absent when Chrome gives the element no box. */
  onScreen: z.boolean().optional(),
  enabled: z.boolean(),
  attributeValue: z.string().nullable(),
});
export type ElementState = z.infer<typeof ElementStateSchema>;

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
