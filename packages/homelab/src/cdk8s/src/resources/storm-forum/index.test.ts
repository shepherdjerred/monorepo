import { App, Chart, Testing } from "cdk8s";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createStormForumChart } from "./index.ts";
import { ReleaseSchema } from "./release-schema.ts";
import {
  ForumReleaseIdSchema,
  FORUM_RECOVERY_ANNOTATIONS,
} from "@shepherdjerred/ops-model/forum-recovery.ts";
import { resetProbeRegistry } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";
import { createServiceProbesChart } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/service-probes-chart.ts";

const fixture = {
  stage: "beta" as const,
  image: `docker.io/shepherdjerred/storm-forum@sha256:${"a".repeat(64)}`,
  secretItemId: "a".repeat(26),
  bundleSha256: "b".repeat(64),
  bundleKey: "releases/test.zip",
  releaseId: "c".repeat(12),
  trustedConnectorCidr: "10.244.0.0/16",
};

describe("forum release job contract", () => {
  it("renders the release job without backup credentials", () => {
    resetProbeRegistry();
    const rendered = Testing.synth(createStormForumChart(new App(), fixture));
    expect(
      JSON.stringify(rendered.find((resource) => resource.kind === "Job")),
    ).not.toContain("BACKUP_");
    expect(
      JSON.stringify(rendered.find((resource) => resource.kind === "Job")),
    ).toContain(
      JSON.stringify({ name: "RUNTIME_IMAGE", value: fixture.image }),
    );
  });
  it.each([12, 32])(
    "renders a native-journal identity accepted by the producer for %i-character release IDs",
    (length) => {
      resetProbeRegistry();
      const releaseId = "c".repeat(length);
      const resources = Testing.synth(
        createStormForumChart(new App(), { ...fixture, releaseId }),
      );
      const releaseContainer = z.object({
        env: z.array(
          z.object({
            name: z.string(),
            value: z.string().optional(),
            valueFrom: z.unknown().optional(),
          }),
        ),
      });
      const job = z
        .object({
          spec: z.object({
            template: z.object({
              spec: z.object({
                containers: z.array(releaseContainer).length(1),
              }),
            }),
          }),
        })
        .parse(resources.find((resource) => resource.kind === "Job"));
      const env = job.spec.template.spec.containers[0]?.env;
      expect(
        ForumReleaseIdSchema.parse(
          env?.find((value) => value.name === "FORUM_RELEASE_ID")?.value,
        ),
      ).toBe(releaseId);
      expect(
        env?.find((value) => value.name === "FORUM_RECOVERY_INTENT_ID")
          ?.valueFrom,
      ).toEqual({
        fieldRef: {
          fieldPath: `metadata.annotations['${FORUM_RECOVERY_ANNOTATIONS.intent}']`,
        },
      });
    },
  );
});

describe("forum isolation and release resources", () => {
  it.each(["beta", "prod"] as const)(
    "renders distinct public and admin health probes for %s",
    (stage) => {
      resetProbeRegistry();
      const app = new App();
      createStormForumChart(app, { ...fixture, stage });
      createServiceProbesChart(app);
      const probes = Testing.synth(
        Chart.of(app.node.findChild("service-probes")),
      );
      const namespace = stage === "prod" ? "storm-forum" : "storm-forum-beta";
      const targets = JSON.stringify(probes);
      expect(targets).toContain(
        `http://storm-forum.${namespace}.svc.cluster.local:8080/readyz`,
      );
      expect(targets).toContain(
        `storm-forum-admin.${namespace}.svc.cluster.local:8081`,
      );
      expect(probes).toHaveLength(stage === "prod" ? 3 : 2);
      expect(new Set(probes.map((probe) => probe.metadata.name)).size).toBe(
        probes.length,
      );
    },
  );
  it("serves the production community on the apex with no forum subdomain", () => {
    resetProbeRegistry();
    const rendered = Testing.synth(
      createStormForumChart(new App(), { ...fixture, stage: "prod" }),
    );
    const bindings = rendered.filter(
      (resource) => resource.kind === "TunnelBinding",
    );
    expect(bindings).toHaveLength(1);
    expect(JSON.stringify(bindings)).toContain('"fqdn":"ts-mc.net"');
    expect(JSON.stringify(rendered)).toContain('"value":"https://ts-mc.net"');
    expect(JSON.stringify(rendered)).not.toContain("forum.ts-mc.net");
  });
  it("configures robots.txt, well-known change-password, and CSP in the nginx ConfigMap", () => {
    resetProbeRegistry();
    const rendered = Testing.synth(
      createStormForumChart(new App(), { ...fixture, stage: "prod" }),
    );
    const configMap = z
      .object({
        data: z.object({
          "nginx.conf": z.string(),
        }),
      })
      .parse(rendered.find((resource) => resource.kind === "ConfigMap"));
    const nginxConf = configMap.data["nginx.conf"];
    expect(nginxConf).toContain("location = /robots.txt {");
    expect(nginxConf).toContain("Sitemap: https://ts-mc.net/sitemap.xml");
    expect(nginxConf).toContain(
      "location = /.well-known/change-password { return 302 https://ts-mc.net/account/security; }",
    );
    expect(
      nginxConf.indexOf("location = /.well-known/change-password"),
    ).toBeLessThan(nginxConf.indexOf(String.raw`location ~ /\. {`));
    expect(nginxConf).toContain("add_header Content-Security-Policy ");
    expect(nginxConf).toContain("https://challenges.cloudflare.com");
    expect(nginxConf).not.toContain("https://j.sjer.red");
    expect(nginxConf).toContain("https://t.sjer.red");
    expect(nginxConf).toContain("https://s.pinimg.com");
    expect(nginxConf).toMatch(
      /connect-src [^;]*https:\/\/logging\.sjer\.red[ ;]/u,
    );
  });
  it("keeps staging private, password protected, and installs only through an explicit Job", () => {
    resetProbeRegistry();
    const chart = createStormForumChart(new App(), fixture);
    const rendered = Testing.synth(chart);
    const json = JSON.stringify(rendered);
    expect(
      rendered.filter((resource) => resource.kind === "TunnelBinding"),
    ).toHaveLength(0);
    expect(json).toContain(
      "auth_basic_user_file /etc/storm-forum/staging.htpasswd",
    );
    expect(json).toContain('"/etc/storm-forum/smtp-ca"');
    expect(json).toContain('"MAIL_SMTP_USERNAME"');
    expect(json).toContain('"MAIL_SMTP_PASSWORD"');
    expect(json).not.toContain("POSTAL_");
    expect(json).not.toContain("/etc/postal");
    expect(json).toContain('"type":"Recreate"');
    expect(json).toContain('"runAsNonRoot":true');
    expect(json).toContain('"storage":"32Gi"');
    const deployments = rendered.filter(
      (resource) => resource.kind === "Deployment",
    );
    expect(JSON.stringify(deployments)).not.toContain('"release"]');
    expect(rendered.filter((resource) => resource.kind === "Job")).toHaveLength(
      1,
    );
    const database = rendered.find(
      (resource) =>
        resource.kind === "Deployment" &&
        JSON.stringify(resource.metadata).includes("storm-forum-database"),
    );
    const web = rendered.find(
      (resource) =>
        resource.kind === "Deployment" &&
        JSON.stringify(resource.metadata).includes("storm-forum-web"),
    );
    expect(JSON.stringify(database?.metadata)).toContain(
      '"argocd.argoproj.io/sync-wave":"-1"',
    );
    expect(JSON.stringify(web?.metadata)).toContain(
      '"argocd.argoproj.io/sync-wave":"1"',
    );
    expect(
      rendered.filter((resource) => resource.kind === "CronJob"),
    ).toHaveLength(0);
    const role = rendered.find((resource) => resource.kind === "Role");
    expect(role?.rules).toEqual([
      {
        apiGroups: ["apps"],
        resources: ["statefulsets"],
        resourceNames: ["minecraft-tsmc"],
        verbs: ["get"],
      },
    ]);
  });
  it("rejects a mutable image tag before creating infrastructure", () => {
    expect(() =>
      createStormForumChart(new App(), {
        ...fixture,
        image: "docker.io/shepherdjerred/storm-forum:latest",
      }),
    ).toThrow();
  });
  it("keeps the recovery storage pair private to beta and refuses retired backup inputs", () => {
    expect(
      ReleaseSchema.safeParse({
        ...fixture,
        stage: "prod",
        storageSlot: "recovery",
      }).success,
    ).toBe(false);
    expect(
      ReleaseSchema.safeParse({
        ...fixture,
        restore: {
          manifestKey:
            "snapshots/prod/f8d36d3a-e74e-4b28-a661-b03ed85c7e55/manifest.json",
          runtimeImage: fixture.image,
        },
      }).success,
    ).toBe(false);
  });
  it("refuses the catalog's unpublished bootstrap marker for an active release", () => {
    expect(() =>
      createStormForumChart(new App(), {
        ...fixture,
        image: `docker.io/shepherdjerred/storm-forum@sha256:${"0".repeat(64)}`,
      }),
    ).toThrow();
  });
});

const WaveMetadataSchema = z.object({
  name: z.string(),
  annotations: z.object({
    "argocd.argoproj.io/sync-wave": z.string().regex(/^-?\d+$/),
  }),
});
const ClaimSchema = z.object({ metadata: WaveMetadataSchema });
const ConsumerSchema = z.object({
  metadata: WaveMetadataSchema,
  spec: z.object({
    template: z.object({
      spec: z.object({
        volumes: z.array(
          z.object({
            persistentVolumeClaim: z
              .object({ claimName: z.string() })
              .optional(),
          }),
        ),
      }),
    }),
  }),
});

describe("forum delayed storage binding", () => {
  it.each([
    { stage: "prod", storageSlot: "primary" },
    { stage: "beta", storageSlot: "primary" },
    { stage: "beta", storageSlot: "recovery" },
  ] as const)(
    "applies active claims with their first consumer for $stage/$storageSlot",
    (release) => {
      resetProbeRegistry();
      const rendered = Testing.synth(
        createStormForumChart(new App(), { ...fixture, ...release }),
      );
      const claims = rendered
        .filter((resource) => resource.kind === "PersistentVolumeClaim")
        .map((resource) => ClaimSchema.parse(resource));
      const firstConsumers = new Map<string, number>();
      for (const rawConsumer of rendered.filter(
        (resource) => resource.kind === "Deployment" || resource.kind === "Job",
      )) {
        const consumer = ConsumerSchema.parse(rawConsumer);
        const wave = Number(
          consumer.metadata.annotations["argocd.argoproj.io/sync-wave"],
        );
        for (const volume of consumer.spec.template.spec.volumes) {
          if (!volume.persistentVolumeClaim) continue;
          const name = volume.persistentVolumeClaim.claimName;
          const previous = firstConsumers.get(name);
          if (previous === undefined || wave < previous) {
            firstConsumers.set(name, wave);
          }
        }
      }
      expect(firstConsumers.size).toBe(2);
      for (const [name, wave] of firstConsumers) {
        const claim = claims.find(
          (resource) => resource.metadata.name === name,
        );
        if (!claim) throw new Error(`Missing active claim ${name}`);
        expect(
          Number(claim.metadata.annotations["argocd.argoproj.io/sync-wave"]),
          `${name} must bind in its first consumer's wave`,
        ).toBe(wave);
      }
    },
  );
});

describe("forum PHP-FPM liveness and OpenMetrics scrape", () => {
  it("routes /livez through PHP-FPM ping, keeps /nginx-livez separate, and exports a ServiceMonitor", () => {
    resetProbeRegistry();
    const rendered = Testing.synth(
      createStormForumChart(new App(), { ...fixture, stage: "prod" }),
    );
    const configMap = rendered.find(
      (resource) => resource.kind === "ConfigMap",
    );
    const nginxConf = JSON.stringify(configMap);
    expect(nginxConf).toContain("location = /nginx-livez");
    expect(nginxConf).toContain("fastcgi_param SCRIPT_FILENAME /fpm-ping;");
    expect(nginxConf).toContain("listen 8084;");
    expect(nginxConf).toContain("fastcgi_param SCRIPT_FILENAME /fpm-status;");
    expect(nginxConf).toContain("fastcgi_param QUERY_STRING openmetrics;");

    const deployment = JSON.stringify(
      rendered.find(
        (resource) =>
          resource.kind === "Deployment" &&
          resource.metadata.name === "storm-forum-web",
      ),
    );
    expect(deployment).toContain('"path":"/nginx-livez"');
    expect(deployment).toContain('"path":"/livez"');

    const serviceMonitor = rendered.find(
      (resource) => resource.kind === "ServiceMonitor",
    );
    expect(serviceMonitor).toBeDefined();
    expect(JSON.stringify(serviceMonitor)).toContain('"port":"metrics"');
    expect(JSON.stringify(serviceMonitor)).toContain('"path":"/metrics"');
  });
});
