import { App, Chart } from "cdk8s";
import { expect, test } from "vitest";
import { parse, parseAllDocuments } from "yaml";
import { z } from "zod";
import { createKubernetesEventExporter } from "./kubernetes-event-exporter.ts";

function manifests(): unknown[] {
  const app = new App();
  createKubernetesEventExporter(new Chart(app, "test"));
  return parseAllDocuments(app.synthYaml()).map((document): unknown =>
    document.toJS(),
  );
}

function manifest<T>(schema: z.ZodType<T>): T {
  const match = manifests()
    .map((document) => schema.safeParse(document))
    .find((result) => result.success);
  if (!match?.success) throw new Error("Manifest was not synthesized");
  return match.data;
}

test("keeps up with the cluster by not looking up each event's object", () => {
  const { data } = manifest(
    z.object({
      kind: z.literal("ConfigMap"),
      data: z.object({ "config.yaml": z.string() }),
    }),
  );
  expect(parse(data["config.yaml"])).toMatchObject({
    omitLookup: true,
    maxEventAgeSeconds: 300,
  });

  // Without lookups it reads events and nothing else.
  const { rules } = manifest(
    z.object({
      kind: z.literal("ClusterRole"),
      rules: z.array(z.object({ resources: z.array(z.string()) })),
    }),
  );
  expect(rules.flatMap((rule) => rule.resources)).toEqual(["events"]);
});

test("labels its log stream only with text that needs no template", () => {
  const { data } = manifest(
    z.object({
      kind: z.literal("ConfigMap"),
      data: z.object({ "config.yaml": z.string() }),
    }),
  );
  // The Loki sink sends labels as written, so a template would arrive unfilled.
  expect(parse(data["config.yaml"])).toMatchObject({
    receivers: [{ loki: { streamLabels: { app: "kubernetes-events" } } }],
  });
  expect(data["config.yaml"]).not.toContain("{{");
});

test("restarts the exporter when its configuration changes", () => {
  const { data } = manifest(
    z.object({
      kind: z.literal("ConfigMap"),
      data: z.object({ "config.yaml": z.string() }),
    }),
  );
  const { spec } = manifest(
    z.object({
      kind: z.literal("Deployment"),
      spec: z.object({
        template: z.object({
          metadata: z.object({
            annotations: z.object({ "checksum/config": z.string() }),
          }),
        }),
      }),
    }),
  );
  expect(spec.template.metadata.annotations["checksum/config"]).toBe(
    new Bun.CryptoHasher("sha256").update(data["config.yaml"]).digest("hex"),
  );
});
