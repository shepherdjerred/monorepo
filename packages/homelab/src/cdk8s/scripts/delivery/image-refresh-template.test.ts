import { afterAll, expect, test } from "vitest";
import { App } from "cdk8s";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { stringify } from "yaml";
import { createDeliveryChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/platform/delivery.ts";
import { createDeliveryControlPlaneChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/platform/delivery-control-plane.ts";
import { createBuildkitdChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/platform/buildkitd.ts";
import {
  deliveryActivation,
  deliveryExecutorActivation,
} from "@shepherdjerred/homelab/cdk8s/src/resources/delivery/activation.ts";
import { resetProbeRegistry } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";
import {
  prepareDockerHubPullSecrets,
  attachDockerHubPullSecrets,
} from "@shepherdjerred/homelab/cdk8s/src/dockerhub-pull-secrets.ts";
import { applyOrdinaryDeliveryImageBindings } from "@shepherdjerred/homelab/cdk8s/src/ordinary-delivery-image-bindings.ts";
import { applyApplicationReleasePolicy } from "@shepherdjerred/homelab/cdk8s/src/application-release-policy.ts";
import { imageRefreshTemplate } from "./image-refresh-template.ts";

const root = await mkdtemp(path.join(tmpdir(), "image-refresh-helm-"));
afterAll(() => rm(root, { recursive: true, force: true }));
const image = `docker.io/shepherdjerred/ci-base@sha256:${"b".repeat(64)}`;

for (const name of [
  "delivery",
  "delivery-control-plane",
  "buildkitd",
] as const) {
  test(`${name} renders the frozen image only when selected`, async () => {
    resetProbeRegistry();
    const app = new App();
    const chart =
      name === "delivery"
        ? createDeliveryChart(app, deliveryActivation())
        : name === "delivery-control-plane"
          ? createDeliveryControlPlaneChart(app, deliveryExecutorActivation())
          : createBuildkitdChart(app, deliveryActivation());
    prepareDockerHubPullSecrets(app);
    applyOrdinaryDeliveryImageBindings(app);
    attachDockerHubPullSecrets(app);
    applyApplicationReleasePolicy(app);
    const manifest = chart
      .toJson()
      .map((r) => stringify(r))
      .join("---\n");
    const directory = path.join(root, name);
    await mkdir(path.join(directory, "templates"), { recursive: true });
    await Bun.write(
      path.join(directory, "Chart.yaml"),
      `apiVersion: v2\nname: ${name}\nversion: 1.0.0\n`,
    );
    await Bun.write(
      path.join(directory, "templates", "test.yaml"),
      imageRefreshTemplate(manifest, name),
    );
    const run = async (runner?: string) => {
      const child = Bun.spawn(
        [
          "helm",
          "template",
          "test",
          directory,
          "--set-string",
          `delivery.image=docker.io/shepherdjerred/delivery@sha256:${"c".repeat(64)}`,
          "--set-string",
          `delivery.images.delivery-control-plane=docker.io/shepherdjerred/temporal-worker@sha256:${"c".repeat(64)}`,
          "--set-string",
          `delivery.dependencies.buildkitd=docker.io/shepherdjerred/buildkitd@sha256:${"c".repeat(64)}`,
          ...(runner === undefined
            ? []
            : ["--set-string", `delivery.imageRefreshRunner=${runner}`]),
        ],
        { stdout: "pipe", stderr: "pipe", windowsHide: true },
      );
      return {
        code: await child.exited,
        output: await new Response(child.stdout).text(),
        error: await new Response(child.stderr).text(),
      };
    };
    const off = await run();
    expect(off.code).toBe(0);
    expect(off.output).not.toContain("delivery-image-refresh-jobs");
    const on = await run(image);
    expect(on.code).toBe(0);
    expect(on.output).toContain("delivery-image-refresh-jobs");
    expect(on.output).not.toContain("f".repeat(64));
    if (name !== "buildkitd") expect(on.output).toContain(image);
    if (name === "delivery-control-plane") {
      expect(on.output).toContain("/usr/local/bin/image-refresh-bun");
      expect(on.output.split(image).length).toBeGreaterThanOrEqual(3);
    }
    const invalid = await run("ci-base:latest");
    expect(invalid.code).not.toBe(0);
    expect(invalid.error).toContain("Invalid qualified image refresh runner");
  });
}
