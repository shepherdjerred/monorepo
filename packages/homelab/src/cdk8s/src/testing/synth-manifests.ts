import { Testing, type Chart } from "cdk8s";
import { z } from "zod";

export const KubernetesMetadataSchema = z.looseObject({
  name: z.string(),
  namespace: z.string().optional(),
  labels: z.record(z.string(), z.string()).optional(),
  annotations: z.record(z.string(), z.string()).optional(),
});

export const KubernetesManifestSchema = z.looseObject({
  kind: z.string(),
  metadata: KubernetesMetadataSchema,
});

/**
 * Synthesizes a chart for a construct test: its manifests in rendered order,
 * their `Kind/name` identities, and a lookup by kind.
 */
export function synthManifests(chart: Chart) {
  const manifests = z
    .array(KubernetesManifestSchema)
    .parse(Testing.synth(chart));
  return {
    manifests,
    identities: manifests.map(
      (manifest) => `${manifest.kind}/${manifest.metadata.name}`,
    ),
    of: (kind: string) =>
      manifests.filter((manifest) => manifest.kind === kind),
  };
}
