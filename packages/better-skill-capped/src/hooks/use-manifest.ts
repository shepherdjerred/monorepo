import {
  MANIFEST_SCHEMA_VERSION,
  ManifestSchema,
  type Manifest,
} from "@shepherdjerred/better-skill-capped-manifest";

export const MANIFEST_QUERY_KEY = ["manifest", MANIFEST_SCHEMA_VERSION];

export async function fetchManifest(): Promise<Manifest> {
  const response = await fetch("/data/manifest.json", {
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(
      `Manifest fetch failed with status ${String(response.status)}`,
    );
  }
  return ManifestSchema.parse(await response.json());
}
