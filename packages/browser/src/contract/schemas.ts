import { z } from "zod";

export const EngineKindSchema = z.enum(["chromium", "firefox", "webkit"]);
export type EngineKind = z.infer<typeof EngineKindSchema>;

export const ScopeNameSchema = z.enum([
  "local",
  "streambot",
  "temporal",
  "media",
  "bazarr",
  "hub",
  "device",
]);
export type ScopeName = z.infer<typeof ScopeNameSchema>;

export const IdpiBlockModeSchema = z.enum([
  "untrusted-external",
  "strict-all",
  "wrap-only",
]);
export type IdpiBlockMode = z.infer<typeof IdpiBlockModeSchema>;

export const ProfileNameSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][\w.-]*$/iu, "Invalid profile name");

export const ViewportSchema = z.object({
  width: z.number().int().min(160).max(4096),
  height: z.number().int().min(160).max(4096),
});
export type Viewport = z.infer<typeof ViewportSchema>;

export const ColorSchemeSchema = z.enum(["light", "dark", "no-preference"]);
export type ColorScheme = z.infer<typeof ColorSchemeSchema>;

export const CreateSessionInputSchema = z.object({
  agentId: z.string().min(1).max(160).optional(),
  worktree: z.string().min(1).max(300).optional(),
  profileName: ProfileNameSchema.optional(),
  engine: EngineKindSchema.default("chromium"),
  extensions: z.boolean().default(false),
  headed: z.boolean().default(false),
  humanize: z.boolean().default(false),
  viewport: ViewportSchema.optional(),
  colorScheme: ColorSchemeSchema.optional(),
  ttlSeconds: z.number().int().min(30).max(86_400).optional(),
  recordVideo: z.boolean().default(false),
});
export type CreateSessionInput = z.infer<typeof CreateSessionInputSchema>;

export const SessionInfoSchema = z.object({
  id: z.string().min(1),
  agentId: z.string().nullable(),
  worktree: z.string().nullable(),
  scope: ScopeNameSchema,
  engine: EngineKindSchema,
  mode: z.enum(["ephemeral-pool", "persistent-profile"]),
  profileName: z.string().nullable(),
  headed: z.boolean(),
  extensionsLoaded: z.array(z.string()),
  tabIds: z.array(z.string()),
  createdAt: z.string(),
  lastActiveAt: z.string(),
  expiresAt: z.string(),
});
export type SessionInfo = z.infer<typeof SessionInfoSchema>;

export const ProfileInfoSchema = z.object({
  name: ProfileNameSchema,
  path: z.string(),
  running: z.boolean(),
  headed: z.boolean(),
  sessionId: z.string().nullable(),
  extensionsLoaded: z.array(z.string()),
  tabCount: z.number().int().nonnegative(),
  lastActiveAt: z.string().nullable(),
});
export type ProfileInfo = z.infer<typeof ProfileInfoSchema>;

export const StartProfileInputSchema = z.object({
  name: ProfileNameSchema,
  headed: z.boolean().default(false),
  humanize: z.boolean().default(true),
  extensions: z.boolean().default(true),
  viewport: ViewportSchema.optional(),
  agentId: z.string().min(1).max(160).optional(),
});
export type StartProfileInput = z.infer<typeof StartProfileInputSchema>;

export const TabInfoSchema = z.object({
  id: z.string().min(1),
  sessionId: z.string().min(1),
  profileName: z.string().nullable(),
  url: z.string(),
  title: z.string(),
  activeFrameUrl: z.string().nullable(),
  createdAt: z.string(),
  lastActiveAt: z.string(),
  /** Status of the page this call loaded; absent when nothing was loaded. */
  httpStatus: z.number().int().optional(),
  retryAfter: z.string().optional(),
});
export type TabInfo = z.infer<typeof TabInfoSchema>;

export const OpenTabInputSchema = z.object({
  sessionId: z.string().min(1).optional(),
  profileName: ProfileNameSchema.optional(),
  url: z.string().min(1).optional(),
  initScript: z.string().min(1).max(100_000).optional(),
  waitUntil: z
    .enum(["commit", "domcontentloaded", "load", "networkidle"])
    .default("domcontentloaded"),
  timeoutMs: z.number().int().min(500).max(120_000).default(30_000),
});
export type OpenTabInput = z.infer<typeof OpenTabInputSchema>;

export const NavigateInputSchema = z.object({
  tabId: z.string().min(1),
  url: z.string().min(1),
  waitUntil: z
    .enum(["commit", "domcontentloaded", "load", "networkidle"])
    .default("domcontentloaded"),
  timeoutMs: z.number().int().min(500).max(120_000).default(30_000),
});
export type NavigateInput = z.infer<typeof NavigateInputSchema>;

export const SnapshotNodeSchema = z.object({
  ref: z.string().min(1),
  role: z.string().min(1),
  name: z.string().optional(),
  depth: z.number().int().nonnegative(),
  disabled: z.boolean().optional(),
  checked: z.boolean().optional(),
  url: z.string().optional(),
  tag: z.string().optional(),
  frameUrl: z.string().optional(),
  childFrameUrl: z.string().optional(),
});
export type SnapshotNode = z.infer<typeof SnapshotNodeSchema>;

export const SnapshotInputSchema = z.object({
  tabId: z.string().min(1),
  interactive: z.boolean().default(false),
  diff: z.boolean().default(false),
  /** Adds tag and frame URLs to each node; costs one lookup per node. */
  nodeMetadata: z.boolean().optional(),
  selector: z.string().min(1).max(500).optional(),
  depth: z.number().int().min(1).max(30).optional(),
  maxChars: z.number().int().min(500).max(200_000).default(32_000),
});
export type SnapshotInput = z.infer<typeof SnapshotInputSchema>;

export const SnapshotResultSchema = z.object({
  tabId: z.string().min(1),
  url: z.string(),
  title: z.string(),
  text: z.string(),
  rawText: z.string(),
  nodes: z.array(SnapshotNodeSchema),
  isDiff: z.boolean(),
  truncated: z.boolean(),
  untrustedContent: z.boolean(),
  boundaryNonce: z.string(),
  idpiNotice: z.string(),
  idpiWarning: z.string().optional(),
});
export type SnapshotResult = z.infer<typeof SnapshotResultSchema>;

export const ActionKindSchema = z.enum([
  "click",
  "dblclick",
  "fill",
  "type",
  "press",
  "hover",
  "select",
  "check",
  "uncheck",
  "scroll",
  "focus",
]);
export type ActionKind = z.infer<typeof ActionKindSchema>;

export const ActionInputSchema = z.object({
  tabId: z.string().min(1),
  kind: ActionKindSchema,
  ref: z.string().min(1).optional(),
  selector: z.string().min(1).optional(),
  text: z.string().optional(),
  key: z.string().min(1).optional(),
  value: z.string().optional(),
  deltaX: z.number().optional(),
  deltaY: z.number().optional(),
  timeoutMs: z.number().int().min(200).max(60_000).default(15_000),
  force: z.boolean().default(false),
  /**
   * Refuses the action unless a real pointer or key could do it, and reports an
   * undeclared navigation as an error. Always on after an accessibility
   * snapshot.
   */
  checked: z.literal(true).optional(),
  /** Overrides the session's pointer and typing style for this action. */
  humanize: z.boolean().optional(),
  /** Declares that this action is expected to navigate. */
  waitNav: z.boolean().optional(),
  /** Declares a form submission; it is dispatched at most once. */
  submit: z.boolean().optional(),
  scrollX: z.number().optional(),
  scrollY: z.number().optional(),
});
export type ActionInput = z.infer<typeof ActionInputSchema>;

const SubmitStateSchema = z.object({
  url: z.string(),
  dialogOpen: z.boolean(),
});

/** What the page visibly did after a declared submission. */
export const SubmitOutcomeSchema = z.object({
  status: z.enum(["succeeded", "pending"]),
  signal: z.enum([
    "url_changed",
    "document_changed",
    "dialog_closed",
    "no_terminal_change",
  ]),
  dispatch: z.literal("acknowledged"),
  elapsedMs: z.number().int().nonnegative(),
  before: SubmitStateSchema,
  after: SubmitStateSchema,
});
export type SubmitOutcome = z.infer<typeof SubmitOutcomeSchema>;

export const ActionResultSchema = z.object({
  ok: z.boolean(),
  tabId: z.string(),
  kind: ActionKindSchema,
  url: z.string(),
  /** The fields below are set by checked actions only. */
  navigated: z.boolean().optional(),
  postState: SubmitOutcomeSchema.optional(),
  openedTabIds: z.array(z.string()).optional(),
  warning: z.string().optional(),
});
export type ActionResult = z.infer<typeof ActionResultSchema>;

export const ScreenshotInputSchema = z.object({
  tabId: z.string().min(1),
  fullPage: z.boolean().default(false),
  selector: z.string().min(1).optional(),
  ref: z.string().min(1).optional(),
  format: z.enum(["png", "jpeg"]).default("png"),
  quality: z.number().int().min(1).max(100).optional(),
  timeoutMs: z.number().int().min(500).max(60_000).default(20_000),
});
export type ScreenshotInput = z.infer<typeof ScreenshotInputSchema>;

export const ScreenshotResultSchema = z.object({
  tabId: z.string(),
  format: z.enum(["png", "jpeg"]),
  width: z.number().int().nonnegative(),
  height: z.number().int().nonnegative(),
  dataBase64: z.string().min(1),
});
export type ScreenshotResult = z.infer<typeof ScreenshotResultSchema>;

export const EvaluateInputSchema = z.object({
  tabId: z.string().min(1),
  expression: z.string().min(1).max(100_000),
  timeoutMs: z.number().int().min(200).max(60_000).default(15_000),
});
export type EvaluateInput = z.infer<typeof EvaluateInputSchema>;

export const EvaluateResultSchema = z.object({
  tabId: z.string(),
  result: z.unknown(),
  untrustedContent: z.boolean(),
});
export type EvaluateResult = z.infer<typeof EvaluateResultSchema>;

export const NetworkFilterSchema = z.object({
  tabId: z.string().min(1),
  urlContains: z.string().min(1).optional(),
  method: z.string().min(1).optional(),
  status: z.number().int().optional(),
  limit: z.number().int().min(1).max(500).default(100),
  clear: z.boolean().default(false),
});
export type NetworkFilter = z.infer<typeof NetworkFilterSchema>;

export const NetworkEntrySchema = z.object({
  url: z.string(),
  method: z.string(),
  status: z.number().int().optional(),
  resourceType: z.string(),
  requestHeaders: z.record(z.string(), z.string()),
  timestamp: z.string(),
});
export type NetworkEntry = z.infer<typeof NetworkEntrySchema>;

export const ConsoleEntrySchema = z.object({
  level: z.string(),
  text: z.string(),
  location: z.string().optional(),
  timestamp: z.string(),
});
export type ConsoleEntry = z.infer<typeof ConsoleEntrySchema>;

export const PageErrorEntrySchema = z.object({
  message: z.string(),
  stack: z.string().optional(),
  timestamp: z.string(),
});
export type PageErrorEntry = z.infer<typeof PageErrorEntrySchema>;

export const FrameInputSchema = z.object({
  tabId: z.string().min(1),
  target: z.string().min(1),
});
export type FrameInput = z.infer<typeof FrameInputSchema>;

export const FrameResultSchema = z.object({
  tabId: z.string(),
  frameUrl: z.string(),
  frameName: z.string(),
  availableFrames: z.array(
    z.object({
      name: z.string(),
      url: z.string(),
    }),
  ),
});
export type FrameResult = z.infer<typeof FrameResultSchema>;

export const EmulationInputSchema = z.object({
  tabId: z.string().min(1),
  viewport: ViewportSchema.optional(),
  colorScheme: ColorSchemeSchema.optional(),
});
export type EmulationInput = z.infer<typeof EmulationInputSchema>;

export const WaitInputSchema = z.object({
  tabId: z.string().min(1),
  selector: z.string().min(1).optional(),
  loadState: z.enum(["load", "domcontentloaded", "networkidle"]).optional(),
  timeoutMs: z.number().int().min(100).max(120_000).default(15_000),
});
export type WaitInput = z.infer<typeof WaitInputSchema>;

export const AddInitScriptInputSchema = z.object({
  tabId: z.string().min(1),
  script: z.string().min(1).max(100_000),
});
export type AddInitScriptInput = z.infer<typeof AddInitScriptInputSchema>;

export const ElementQueryInputSchema = z.object({
  tabId: z.string().min(1),
  ref: z.string().min(1).optional(),
  selector: z.string().min(1).optional(),
  attribute: z.string().min(1).optional(),
});
export type ElementQueryInput = z.infer<typeof ElementQueryInputSchema>;
