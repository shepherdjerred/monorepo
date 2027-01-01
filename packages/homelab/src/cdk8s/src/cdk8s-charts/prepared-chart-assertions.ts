import { z } from "zod";

const Manifest = z.looseObject({ kind: z.string() });

/** The `kind` of every manifest a chart rendered. */
export function renderedKinds(resources: readonly unknown[]): string[] {
  return z
    .array(Manifest)
    .parse(resources)
    .map((manifest) => manifest.kind);
}
