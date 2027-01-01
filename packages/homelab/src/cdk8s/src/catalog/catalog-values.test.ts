import { App } from "cdk8s";
import { beforeAll, expect, test, vi } from "vitest";
import type * as ReleaseConfiguration from "@shepherdjerred/homelab/cdk8s/src/release-configuration.ts";
import { PipelineDefinitionSchema } from "@shepherdjerred/delivery/contract";
import {
  SCOUT_SUPPORT_INBOX_EPOCH,
  SCOUT_SUPPORT_INBOX_EPOCH_KEY,
  SCOUT_SUPPORT_INBOX_EPOCH_POINTER,
} from "@shepherdjerred/ops-model/static-release-targets.ts";
import { setupCharts } from "@shepherdjerred/homelab/cdk8s/src/setup-charts.ts";
import { walkStrings } from "@shepherdjerred/homelab/cdk8s/src/catalog/catalog-applications.ts";
import {
  catalogPipelineConfiguration,
  chartImageParameters,
  kustomizeImageParameters,
} from "@shepherdjerred/homelab/cdk8s/src/catalog/catalog-values.ts";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";

vi.mock(
  "@shepherdjerred/homelab/cdk8s/src/release-configuration.ts",
  async (importOriginal) => ({
    ...(await importOriginal<typeof ReleaseConfiguration>()),
    transitionRendering: () => true,
  }),
);

const FIRST_PARTY_DIGEST =
  /(?:shepherdjerred\/[a-z0-9-]+(?:\/[a-z0-9-]+)?|selected)@sha256:[a-f0-9]{64}/u;
const DEPENDENCY =
  /\(get \(get \(\.Values\.delivery \| default dict\) "dependencies" \| default dict\) "([a-z0-9.-]+)"\)/gu;

let app: App;
beforeAll(async () => {
  app = new App({ outdir: ".test-synth-catalog-values" });
  await setupCharts(app);
});

test("no chart carries a first-party image digest and each Delivery dependency is a recipe parameter", () => {
  const dependent: string[] = [];
  for (const chart of app.charts) {
    const digests: string[] = [];
    const dependencies = new Set<string>();
    walkStrings(chart.toJson(), [], (text) => {
      if (FIRST_PARTY_DIGEST.test(text)) digests.push(text);
      for (const [, name = ""] of text.matchAll(DEPENDENCY))
        dependencies.add(name);
    });
    expect({ chart: chart.node.id, digests }).toEqual({
      chart: chart.node.id,
      digests: [],
    });
    if (dependencies.size === 0) continue;
    dependent.push(chart.node.id);
    const parameters = chartImageParameters(app, chart.node.id, "image:own");
    for (const name of dependencies)
      expect(parameters[`delivery.dependencies.${name}`]?.component).toMatch(
        /^image:/u,
      );
  }
  expect(dependent.length).toBeGreaterThan(0);
});

test("a Git source's Kustomize image override binds its acquired image", () => {
  const image = `controller=docker.io/adyanth/cloudflare-operator:${versions["docker.io/adyanth/cloudflare-operator"]}`;
  expect(kustomizeImageParameters("cloudflare-operator", [image])).toEqual({
    "kustomize.images.controller": {
      component: "image:cloudflare-operator",
      format: "reference",
    },
  });
  expect(() => kustomizeImageParameters("cloudflare-operator", [])).toThrow(
    /acquired image parameters match no value: kustomize.images.controller/u,
  );
  expect(() =>
    kustomizeImageParameters("cloudflare-operator", [
      image,
      "busybox=docker.io/library/busybox:1",
    ]),
  ).toThrow(/busybox pins an image without a component/u);
  expect(() =>
    kustomizeImageParameters("cloudflare-operator", ["controller"]),
  ).toThrow(/is not <name>=<image>/u);
});

test("cloudflare-operator runs the controller image of the release its source syncs", () => {
  const [tag] = versions["docker.io/adyanth/cloudflare-operator"].split("@");
  const [release] = versions["adyanth/cloudflare-operator"].split("@");
  expect(`v${String(tag)}`).toBe(release);
});

test("Scout's inbox epoch binds the compatible archive to the existing beta bucket", async () => {
  const pipeline = PipelineDefinitionSchema.parse(
    await Bun.file(
      new URL(
        "../../../../../delivery/registrations/specialized/scout-beta/pipeline.json",
        import.meta.url,
      ),
    ).json(),
  );
  const inactive = catalogPipelineConfiguration(
    "scout-for-lol/beta",
    { pipeline, environment: { configuration: {} } },
    {},
  );
  expect(inactive.pipeline).toBe(pipeline);
  const active = catalogPipelineConfiguration(
    "scout-for-lol/beta",
    {
      pipeline,
      environment: {
        configuration: {
          [SCOUT_SUPPORT_INBOX_EPOCH_KEY]: SCOUT_SUPPORT_INBOX_EPOCH,
        },
      },
    },
    {},
  );
  expect(active.configuration.forwardOnly).toEqual([
    SCOUT_SUPPORT_INBOX_EPOCH_POINTER,
  ]);
  expect(active.pipeline).toMatchObject({
    scoutSite: {
      bucket: "scout-frontend-beta",
      archiveComponent: "archive:scout-frontend-beta-support-inbox-v1",
    },
  });
});
