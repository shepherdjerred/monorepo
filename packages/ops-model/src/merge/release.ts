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
  /** `null` registers a producer whose vault item does not exist yet. It gets
   * no credential, so Hub refuses its submissions. */
  producerItems: z.record(MergeProducerSchema, item.nullable()),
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
      ...Object.values(release.producerItems).filter((id) => id !== null),
    ];
    return (
      new Set(items).size === items.length &&
      !Object.values(release.producerLogins).includes(release.appLogin)
    );
  }, "Merge requires separate worker, provider and producer items and a dedicated App");
export type MergeRelease = z.infer<typeof MergeReleaseSchema>;
export const MERGE_RELEASE = MergeReleaseSchema.parse({
  stage: "active",
  appId: 6_317_684,
  appLogin: "shepherdjerred-merge[bot]",
  authItem: "7uhnbkvtk7kexnzmci4da4uke4",
  providerItem: "hf4nvyvuwmlqzh2pvix2jstasa",
  producerLogins: {
    "ci-image-pin": "long-summer-intern[bot]",
    "data-dragon": "long-summer-intern[bot]",
    "scout-queue-windows": "long-summer-intern[bot]",
    "link-rot": "long-summer-intern[bot]",
    "cooklang-release": "long-summer-intern[bot]",
    "scout-lane-priors": "long-summer-intern[bot]",
    "scout-champion-meta": "long-summer-intern[bot]",
    "scout-tips": "long-summer-intern[bot]",
    "glitter-context": "long-summer-intern[bot]",
    renovate: "long-summer-intern[bot]",
  },
  producerItems: {
    "ci-image-pin": "vrb3yecxkfu7rrtmsyuncmxpmu",
    "data-dragon": "pbxjlzgdng536f6zkfyrj736ke",
    "scout-queue-windows": "5ik52hoe5vmuykibom7l6jwzwu",
    "link-rot": "xsjnym6xjb2g64mokojjav6tc4",
    "cooklang-release": "4awx7hvmtxw67lbhxc3jlar7vu",
    "scout-lane-priors": "lj5mjreyxh3d665mxuuur4mm24",
    "scout-champion-meta": "di3mbcuspy5scblpmm4p35d5dy",
    "scout-tips": "c323t4o65npkfdgjqjrjkriyv4",
    "glitter-context": "ui6pxqkhgntkqibp6kiwugfyau",
    renovate: null,
  },
});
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
