import { z } from "zod";
import { MergeProducerSchema, type MergeProducer } from "./index.ts";

/** One source of truth for the dedicated worker, CI push actor and
 * submit-only producers. All vault references are item IDs, never values. */
const item = z.string().regex(/^[a-z2-7]{26}$/u);
const bound = z.strictObject({
  appId: z.int().positive(),
  appLogin: z.string().regex(/^[a-z0-9][a-z0-9-]*\[bot\]$/u),
  authItem: item,
  providerItem: item,
  producerLogins: z.record(MergeProducerSchema, z.string().trim().min(1)),
  producerItems: z.record(MergeProducerSchema, item),
});
export const MergeReleaseSchema = z
  .discriminatedUnion("stage", [
    z.strictObject({ stage: z.literal("prepared") }),
    bound.extend({ stage: z.literal("provisioned") }),
    bound.extend({ stage: z.literal("active") }),
  ])
  .refine((release) => {
    if (release.stage === "prepared") return true;
    const items = [
      release.authItem,
      release.providerItem,
      ...Object.values(release.producerItems),
    ];
    return (
      new Set(items).size === items.length &&
      !Object.values(release.producerLogins).includes(release.appLogin)
    );
  }, "Merge requires separate worker, provider and producer items and a dedicated App");
export type MergeRelease = z.infer<typeof MergeReleaseSchema>;
export const MERGE_RELEASE = MergeReleaseSchema.parse({ stage: "prepared" });
export const MERGE_WRITER_RULESET = "merge-writer";
export const MERGE_SUBMIT_ORIGIN =
  "http://alert-dashboard-alert-dashboard-service.alert-dashboard:7341";

export const MERGE_CI_PRODUCERS = {
  "ci-image-pin": [
    "ci-base-refresh",
    "ci-playwright-refresh",
    "maintenance-ci-images",
  ],
  "cooklang-release": ["publish"],
} as const satisfies Partial<Record<MergeProducer, readonly string[]>>;

export function mergeProducerSecretName(producer: MergeProducer): string {
  return "merge-submit-" + producer;
}
