import { imageRefreshJobManifest } from "@shepherdjerred/ops-model/image-refresh-job.ts";

/** Model the observed Job after Kubernetes has supplied volume defaults. */
export function completedJobFixture(intentId: string, runnerImage: string) {
  const manifest = imageRefreshJobManifest({ intentId, runnerImage });
  for (const volume of manifest.spec.template.spec.volumes) {
    const source = volume.projected ?? volume.configMap;
    if (source !== undefined) Object.assign(source, { defaultMode: 420 });
  }
  return {
    ...manifest,
    metadata: { ...manifest.metadata, uid: "job-uid" },
    status: { conditions: [{ type: "Complete", status: "True" }] },
  };
}
