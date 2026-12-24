import { z } from "zod";
import {
  IdpiBlockModeSchema,
  ProfileInfoSchema,
  SessionInfoSchema,
  TabInfoSchema,
} from "./schemas.ts";

export const DaemonStateSchema = z.object({
  pid: z.number().int().positive(),
  startedAt: z.string().min(1),
  protocolVersion: z.number().int().positive(),
  socketPath: z.string().min(1),
  ttlSeconds: z.number().int().nonnegative(),
  entry: z.string().min(1),
});
export type DaemonState = z.infer<typeof DaemonStateSchema>;

export const BrowserEventSchema = z.object({
  id: z.string(),
  timestamp: z.string(),
  kind: z.enum([
    "session_created",
    "session_revoked",
    "profile_started",
    "profile_stopped",
    "navigation_error",
    "idpi_warning",
    "idpi_blocked",
    "action_error",
    "doctor_run",
  ]),
  host: z.string(),
  sessionId: z.string().nullable(),
  profileName: z.string().nullable(),
  agentId: z.string().nullable(),
  url: z.string().nullable(),
  detail: z.string(),
});
export type BrowserEvent = z.infer<typeof BrowserEventSchema>;

export const ExtensionStatusSchema = z.object({
  id: z.string(),
  version: z.string(),
  installed: z.boolean(),
  path: z.string(),
});
export type ExtensionStatus = z.infer<typeof ExtensionStatusSchema>;

export const DoctorCheckSchema = z.object({
  name: z.string(),
  ok: z.boolean(),
  detail: z.string(),
});
export type DoctorCheck = z.infer<typeof DoctorCheckSchema>;

export const DoctorReportSchema = z.object({
  ok: z.boolean(),
  host: z.string(),
  platform: z.string(),
  runtime: z.string(),
  chromiumPath: z.string().nullable(),
  chromiumVersion: z.string().nullable(),
  extensions: z.array(ExtensionStatusSchema),
  checks: z.array(DoctorCheckSchema),
  checkedAt: z.string(),
});
export type DoctorReport = z.infer<typeof DoctorReportSchema>;

export const DaemonStatusSchema = z.object({
  ok: z.boolean(),
  host: z.string(),
  platform: z.string(),
  pid: z.number().int().positive(),
  protocolVersion: z.number().int().positive(),
  startedAt: z.string(),
  uptimeSeconds: z.number().nonnegative(),
  chromiumPath: z.string().nullable(),
  chromiumVersion: z.string().nullable(),
  xvfbDisplay: z.string().nullable(),
  sharedPoolRunning: z.boolean(),
  idpiMode: IdpiBlockModeSchema,
  extensions: z.array(ExtensionStatusSchema),
  sessions: z.array(SessionInfoSchema),
  profiles: z.array(ProfileInfoSchema),
  tabs: z.array(TabInfoSchema),
  recentEvents: z.array(BrowserEventSchema),
});
export type DaemonStatus = z.infer<typeof DaemonStatusSchema>;

export const HostHeartbeatSchema = z.object({
  host: z.string().min(1).max(120),
  platform: z.string().min(1).max(40),
  protocolVersion: z.number().int().positive(),
  chromiumVersion: z.string().nullable(),
  sharedPoolRunning: z.boolean(),
  extensions: z.array(ExtensionStatusSchema),
  sessions: z.array(SessionInfoSchema),
  profiles: z.array(ProfileInfoSchema),
  tabs: z.array(TabInfoSchema),
  recentEvents: z.array(BrowserEventSchema).max(50),
  reportedAt: z.string(),
});
export type HostHeartbeat = z.infer<typeof HostHeartbeatSchema>;

export const FleetHostSummarySchema = z.object({
  host: z.string(),
  kind: z.enum(["cluster", "workstation"]),
  platform: z.string(),
  online: z.boolean(),
  stale: z.boolean(),
  chromiumVersion: z.string().nullable(),
  sharedPoolRunning: z.boolean(),
  extensions: z.array(ExtensionStatusSchema),
  sessions: z.array(SessionInfoSchema),
  profiles: z.array(ProfileInfoSchema),
  tabs: z.array(TabInfoSchema),
  lastSeenAt: z.string(),
});
export type FleetHostSummary = z.infer<typeof FleetHostSummarySchema>;

export const FleetOverviewSchema = z.object({
  generatedAt: z.string(),
  hosts: z.array(FleetHostSummarySchema),
  recentEvents: z.array(BrowserEventSchema),
});
export type FleetOverview = z.infer<typeof FleetOverviewSchema>;

export const ExtensionManifestEntrySchema = z.object({
  id: z.string().min(1),
  version: z.string().min(1),
  url: z.url(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/u),
  manifestSubdir: z.string().default("."),
  patch: z.enum([
    "ubol-cookie-notices-complete",
    "anticaptcha-api-key",
    "none",
  ]),
});
export type ExtensionManifestEntry = z.infer<
  typeof ExtensionManifestEntrySchema
>;

export const ExtensionManifestSchema = z.object({
  extensions: z.array(ExtensionManifestEntrySchema),
});
export type ExtensionManifest = z.infer<typeof ExtensionManifestSchema>;
