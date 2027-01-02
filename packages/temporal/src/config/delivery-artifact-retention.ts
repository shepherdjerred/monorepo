import { defineConfig } from "@shepherdjerred/config";
import { createFlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import {
  flagValueKind,
  flagValueSchema,
} from "@shepherdjerred/feature-flags/flag-value-schemas.ts";
import type { ArtifactRetentionPolicyView } from "#shared/delivery-artifact-retention/types.ts";

const FLAGS = {
  mode: "delivery-artifact-retention-mode",
  maxDeletes: "delivery-artifact-retention-max-deletes",
  maxDeleteBytes: "delivery-artifact-retention-max-delete-bytes",
} as const;

/**
 * Deletion is opt-in: the mode defaults to `report`, and an unavailable or
 * failing Flags source resolves to `report` rather than to whatever stale
 * value a cache still holds.
 */
export async function deliveryArtifactRetentionConfig(
  createSource: typeof createFlagConfigSource = createFlagConfigSource,
): Promise<ArtifactRetentionPolicyView> {
  const availability = { value: true };
  const resolver = defineConfig({
    definition: {
      mode: {
        schema: flagValueSchema(FLAGS.mode),
        sources: ["flag", "default"],
        default: "report",
        names: { flag: FLAGS.mode },
      },
      maxDeletes: {
        schema: flagValueSchema(FLAGS.maxDeletes),
        sources: ["flag", "default"],
        default: 500,
        names: { flag: FLAGS.maxDeletes },
      },
      maxDeleteBytes: {
        schema: flagValueSchema(FLAGS.maxDeleteBytes),
        sources: ["flag", "default"],
        default: 50_000_000_000,
        names: { flag: FLAGS.maxDeleteBytes },
      },
    } as const,
    sources: {
      flag: createSource({
        targetingKey: "delivery-artifact-retention-prod",
        attributes: { environment: "prod" },
        kinds: {
          mode: flagValueKind(FLAGS.mode),
          maxDeletes: flagValueKind(FLAGS.maxDeletes),
          maxDeleteBytes: flagValueKind(FLAGS.maxDeleteBytes),
        },
        requireFreshSnapshot: true,
        onUnavailable: () => {
          availability.value = false;
        },
      }),
    },
    hooks: {
      onSourceError: () => {
        availability.value = false;
      },
    },
  });
  const [mode, maxDeletes, maxDeleteBytes] = await Promise.all([
    resolver.get("mode"),
    resolver.get("maxDeletes"),
    resolver.get("maxDeleteBytes"),
  ]);
  return {
    mode: availability.value ? mode.value : "report",
    maxDeletes: maxDeletes.value,
    maxDeleteBytes: maxDeleteBytes.value,
    provenance: {
      mode: mode.source,
      maxDeletes: maxDeletes.source,
      maxDeleteBytes: maxDeleteBytes.source,
    },
  };
}
