import { Gauge } from "prom-client";
import { register } from "#observability/metrics.ts";

export const backblazeStorageBytes = new Gauge({
  name: "backblaze_storage_bytes",
  help: "Backblaze B2 bytes in completed current or historical file versions",
  labelNames: ["bucket", "version"] as const,
  registers: [register],
});

export const backblazeVersions = new Gauge({
  name: "backblaze_file_versions",
  help: "Backblaze B2 completed file versions excluding delete markers",
  labelNames: ["bucket", "version"] as const,
  registers: [register],
});

export const backblazeInventoryTimestamp = new Gauge({
  name: "backblaze_inventory_last_success_timestamp_seconds",
  help: "Unix timestamp of the last complete Backblaze B2 bucket inventory",
  labelNames: ["bucket"] as const,
  registers: [register],
});
