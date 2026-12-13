import { z } from "zod";

/** Remove API-server default file modes while preserving all explicit volume fields. */
export function normalizeKubernetesVolumeDefaults(value: unknown) {
  return z
    .array(z.record(z.string(), z.unknown()))
    .parse(value)
    .map((volume) => {
      for (const field of ["secret", "projected", "configMap"]) {
        if (volume[field] === undefined) continue;
        const source = z.record(z.string(), z.unknown()).parse(volume[field]);
        if (source["defaultMode"] === 420) delete source["defaultMode"];
        volume[field] = source;
      }
      return volume;
    });
}
