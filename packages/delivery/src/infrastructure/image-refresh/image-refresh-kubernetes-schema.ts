import { z } from "zod";

export const ImageRefreshPodMetadataSchema = z.object({
  name: z.string(),
  namespace: z.string(),
  uid: z.string(),
  ownerReferences: z.array(
    z.object({
      kind: z.string(),
      uid: z.string(),
      name: z.string(),
      controller: z.boolean().optional(),
    }),
  ),
});
