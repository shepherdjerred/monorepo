import { Counter, Gauge } from "prom-client";
import { register } from "./metrics.ts";

// ---------------------------------------------------------------------------
// Discord Archive
// ---------------------------------------------------------------------------
// Split out of metrics.ts (which sits at the repo's max-lines cap), the same
// sibling-file pattern as the other split metrics modules. Import from
// #observability/metrics-discord-archive.ts directly, not from metrics.ts.
//
// Every series carries a `guild` label holding the guild profile key
// (`#shared/discord-archive/guild-profiles.ts`). The key set is a committed
// constant, so the label's cardinality is bounded by the number of profiles.

export const discordArchiveDiscordRequestsTotal = new Counter({
  name: "discord_archive_discord_requests_total",
  help: "Discord REST requests made by the archiver, by guild and outcome",
  labelNames: ["guild", "outcome"] as const,
  registers: [register],
});

export const discordArchivePagesTotal = new Counter({
  name: "discord_archive_pages_total",
  help: "Immutable Discord response pages stored by guild and traversal direction",
  labelNames: ["guild", "direction"] as const,
  registers: [register],
});

export const discordArchiveMessagesObservedTotal = new Counter({
  name: "discord_archive_messages_observed_total",
  help: "Message observations captured from Discord REST by guild and traversal direction",
  labelNames: ["guild", "direction"] as const,
  registers: [register],
});

export const discordArchiveDeletedMessagesDetectedTotal = new Counter({
  name: "discord_archive_deleted_messages_detected_total",
  help: "Stored messages newly marked deleted because Discord no longer returns them, by guild",
  labelNames: ["guild"] as const,
  registers: [register],
});

export const discordArchiveInventoryEntries = new Gauge({
  name: "discord_archive_inventory_entries",
  help: "Latest discovered Discord channel/thread inventory by guild and scope decision",
  labelNames: ["guild", "decision"] as const,
  registers: [register],
});

export const discordArchiveInventoryScopeChanges = new Gauge({
  name: "discord_archive_inventory_scope_changes",
  help: "Channel and thread scope changes between the latest Discord inventory and the published baseline, by guild",
  labelNames: ["guild", "change"] as const,
  registers: [register],
});

export const discordArchiveSnapshotMessages = new Gauge({
  name: "discord_archive_snapshot_messages",
  help: "Unique messages in the most recently published complete guild snapshot, by guild",
  labelNames: ["guild"] as const,
  registers: [register],
});

export const discordArchiveLastSnapshotTimestampSeconds = new Gauge({
  name: "discord_archive_last_snapshot_timestamp_seconds",
  help: "Unix timestamp of the most recently published complete guild snapshot, by guild",
  labelNames: ["guild"] as const,
  registers: [register],
});

export const discordArchiveSnapshotMetricsConfigured = new Gauge({
  name: "discord_archive_snapshot_metrics_configured",
  help: "1 when the worker has enough configuration to restore a guild's archive snapshot metrics after restart",
  labelNames: ["guild"] as const,
  registers: [register],
});

export const discordArchiveStorageIntegrityFailuresTotal = new Counter({
  name: "discord_archive_storage_integrity_failures_total",
  help: "Missing, collided, or checksum-invalid Discord archive objects in SeaweedFS, by guild",
  labelNames: ["guild"] as const,
  registers: [register],
});

export const discordArchiveStructureMembers = new Gauge({
  name: "discord_archive_structure_members",
  help: "Members in the most recently captured guild structure snapshot, by guild",
  labelNames: ["guild"] as const,
  registers: [register],
});

export const discordArchiveStructureRoles = new Gauge({
  name: "discord_archive_structure_roles",
  help: "Roles in the most recently captured guild structure snapshot, by guild",
  labelNames: ["guild"] as const,
  registers: [register],
});

export const discordArchiveStructureChannels = new Gauge({
  name: "discord_archive_structure_channels",
  help: "Channels in the most recently captured guild structure snapshot, by guild",
  labelNames: ["guild"] as const,
  registers: [register],
});

export const discordArchiveStructureCapturesTotal = new Counter({
  name: "discord_archive_structure_captures_total",
  help: "Guild structure capture attempts by guild and outcome (success or failure)",
  labelNames: ["guild", "outcome"] as const,
  registers: [register],
});
