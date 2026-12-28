import { beforeAll, describe, expect, test } from "vitest";
import { z } from "zod";
import {
  synthesizedCharts,
  type SynthesizedObject,
} from "@shepherdjerred/homelab/cdk8s/src/testing/synthesized-charts.ts";

const ContainerImageSchema = z.looseObject({
  name: z.string().optional(),
  image: z.string().optional(),
});

const PodSpecImagesSchema = z.looseObject({
  containers: z.array(ContainerImageSchema).optional(),
  initContainers: z.array(ContainerImageSchema).optional(),
  ephemeralContainers: z.array(ContainerImageSchema).optional(),
});

const PodTemplateSpecSchema = z.looseObject({
  template: z.looseObject({ spec: PodSpecImagesSchema.optional() }).optional(),
});

const CronJobSpecSchema = z.looseObject({
  jobTemplate: z
    .looseObject({ spec: PodTemplateSpecSchema.optional() })
    .optional(),
});

const WORKLOAD_KINDS = new Set([
  "Pod",
  "Deployment",
  "StatefulSet",
  "DaemonSet",
  "Job",
  "CronJob",
  "ReplicationController",
  "ReplicaSet",
]);

const EXPLICIT_DIGEST_RE = /^.+@sha256:[a-f0-9]{64}$/u;
const DELIVERY_RECIPE_RE =
  /^docker\.io\/shepherdjerred\/[a-z0-9-]+:delivery-recipe$/u;
const DELIVERY_TEMPLATE_RE =
  /^\{\{ required `Delivery requires image(?::[a-z0-9-]+)?` (?:\(get \(get \(\.Values\.delivery \| default dict\) "(?:images|dependencies)" \| default dict\) "[a-z0-9-]+"\)|\(get \(\.Values\.delivery \| default dict\) "image"\)|\.Values\.delivery\.image) \}\}$/u;
const LATEST_TAG_RE = /:latest(?:@|$)/u;

type ContainerImageEntry = {
  location: string;
  image: string;
};

function extractPodSpec(
  owner: string,
  object: SynthesizedObject,
): z.infer<typeof PodSpecImagesSchema> {
  if (object.spec === undefined) {
    throw new Error(`Workload ${owner} is missing spec`);
  }
  if (object.kind === "Pod") {
    return PodSpecImagesSchema.parse(object.spec);
  }
  if (object.kind === "CronJob") {
    const spec = CronJobSpecSchema.parse(object.spec).jobTemplate?.spec
      ?.template?.spec;
    if (spec === undefined) {
      throw new Error(`CronJob ${owner} is missing jobTemplate pod spec`);
    }
    return spec;
  }
  const spec = PodTemplateSpecSchema.parse(object.spec).template?.spec;
  if (spec === undefined) {
    throw new Error(`Workload ${owner} is missing template pod spec`);
  }
  return spec;
}

function collectObjectImages(
  chartId: string,
  object: SynthesizedObject,
): ContainerImageEntry[] {
  if (!WORKLOAD_KINDS.has(object.kind)) return [];
  const owner = `${chartId}:${object.kind}/${object.metadata.namespace ?? "-"}/${object.metadata.name}`;
  const podSpec = extractPodSpec(owner, object);
  if (podSpec.containers === undefined || podSpec.containers.length === 0) {
    throw new Error(`Workload ${owner} has no containers in pod spec`);
  }
  const groups: readonly [
    string,
    readonly z.infer<typeof ContainerImageSchema>[] | undefined,
  ][] = [
    ["containers", podSpec.containers],
    ["initContainers", podSpec.initContainers],
    ["ephemeralContainers", podSpec.ephemeralContainers],
  ];
  return groups.flatMap(([group, containers]) =>
    (containers ?? []).map((container) => {
      const location = `${owner}:${group}/${container.name ?? "<unnamed>"}`;
      if (container.image === undefined || container.image === "") {
        throw new Error(`Container ${location} is missing image`);
      }
      return { location, image: container.image };
    }),
  );
}

function collectContainerImages(
  charts: ReadonlyMap<string, SynthesizedObject[]>,
): ContainerImageEntry[] {
  return [...charts.entries()].flatMap(([chartId, objects]) =>
    objects.flatMap((object) => collectObjectImages(chartId, object)),
  );
}

function isAllowedImage(image: string): boolean {
  if (LATEST_TAG_RE.test(image)) return false;
  return (
    EXPLICIT_DIGEST_RE.test(image) ||
    DELIVERY_RECIPE_RE.test(image) ||
    DELIVERY_TEMPLATE_RE.test(image)
  );
}

let allImages: ContainerImageEntry[] = [];

beforeAll(async () => {
  allImages = collectContainerImages(await synthesizedCharts());
});

describe("CDK8s synthesized image digest policy", () => {
  test("discovers container images across synthesized CDK8s workloads", () => {
    expect(allImages.length).toBeGreaterThan(50);
  });

  test("no synthesized container uses :latest or :latest@sha256:...", () => {
    const violations = allImages
      .filter(({ image }) => LATEST_TAG_RE.test(image))
      .map(({ location, image }) => `${location} -> ${image}`);
    expect(violations).toEqual([]);
  });

  test("every synthesized container pins an @sha256 digest or uses the Delivery recipe", () => {
    const violations = allImages
      .filter(({ image }) => !isAllowedImage(image))
      .map(({ location, image }) => `${location} -> ${image}`);
    expect(violations).toEqual([]);
  });
});
