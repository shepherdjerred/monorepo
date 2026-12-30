import { beforeEach, expect, test } from "vitest";
import { App, Chart, Size } from "cdk8s";
import { PersistentVolumeClaim, Secret } from "cdk8s-plus-31";
import { z } from "zod";
import { createUnifiedMediaApplication } from "./index.ts";
import { mediaImageReference } from "./image.ts";
import { createMediaChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/media/media.ts";
import {
  createMediaAppChart,
  MEDIA_APP_ACTIVE,
} from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/media/media-app.ts";
import { resetProbeRegistry } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";
import { applyOrdinaryDeliveryImageBindings } from "@shepherdjerred/homelab/cdk8s/src/ordinary-delivery-image-bindings.ts";
import {
  attachDockerHubPullSecrets,
  prepareDockerHubPullSecrets,
} from "@shepherdjerred/homelab/cdk8s/src/dockerhub-pull-secrets.ts";

beforeEach(resetProbeRegistry);
const image = `docker.io/shepherdjerred/media@sha256:${"1".repeat(64)}`;

test("media-app closes the activation gate when inactive and lets media chart retain dockerhub-pull-media when active", async () => {
  expect(MEDIA_APP_ACTIVE).toBe(true);
  const gatedApp = new App();
  const gatedChart = createMediaAppChart(
    gatedApp,
    "docker.io/shepherdjerred/media:delivery-recipe",
    false,
  );
  const gated = z
    .array(
      z.looseObject({
        kind: z.string(),
        metadata: z.looseObject({ name: z.string() }),
        data: z.record(z.string(), z.string()).optional(),
      }),
    )
    .parse(gatedChart.toJson());
  expect(gated).toEqual([
    expect.objectContaining({
      kind: "ConfigMap",
      metadata: expect.objectContaining({
        name: "media-app-activation",
        namespace: "media",
      }),
      data: { active: "false" },
    }),
  ]);

  resetProbeRegistry();
  const app = new App();
  const mediaApp = createMediaAppChart(
    app,
    "docker.io/shepherdjerred/media:delivery-recipe",
  );
  await createMediaChart(app);
  prepareDockerHubPullSecrets(app);
  attachDockerHubPullSecrets(app);

  const ManifestSchema = z.array(
    z.looseObject({
      kind: z.string(),
      metadata: z.looseObject({ name: z.string() }),
    }),
  );
  const mediaAppObjects = ManifestSchema.parse(mediaApp.toJson());
  const legacy = ManifestSchema.parse(
    app.charts.find((chart) => chart.node.id === "media")?.toJson(),
  );
  const legacyKeys = new Set(
    legacy.map((resource) => `${resource.kind}/${resource.metadata.name}`),
  );
  const mediaAppKeys = new Set(
    mediaAppObjects.map(
      (resource) => `${resource.kind}/${resource.metadata.name}`,
    ),
  );
  expect(legacyKeys.has("Deployment/media-media-api")).toBe(false);
  expect(legacyKeys.has("Deployment/media-media-files")).toBe(false);
  expect(legacyKeys.has("Deployment/media-media-network")).toBe(false);
  expect(legacyKeys.has("postgresql/media-postgresql")).toBe(false);
  expect(legacyKeys.has("Deployment/media-streambot")).toBe(true);
  expect(legacyKeys.has("OnePasswordItem/dockerhub-pull-media")).toBe(true);
  expect(mediaAppKeys.has("OnePasswordItem/dockerhub-pull-media")).toBe(false);
});

test("active media-app chart preserves every live Kubernetes object name, immutable selector, shared claim, and PostgreSQL protection", () => {
  const activeApp = new App();
  const activeChart = createMediaAppChart(activeApp, image, true);
  const rendered = z
    .array(
      z.looseObject({
        kind: z.string(),
        metadata: z.looseObject({
          name: z.string(),
          namespace: z.string().optional(),
          annotations: z.record(z.string(), z.string()).optional(),
          labels: z.record(z.string(), z.string()).optional(),
        }),
        spec: z.unknown().optional(),
      }),
    )
    .parse(activeChart.toJson());

  const expectedIdentities = [
    "postgresql/media-postgresql",
    "OnePasswordItem/media-media-config",
    "OnePasswordItem/media-media-mail",
    "OnePasswordItem/media-media-sonarr-credential",
    "OnePasswordItem/media-media-radarr-credential",
    "ServiceAccount/media-operator",
    "ServiceAccount/media-api",
    "OnePasswordItem/media-support",
    "Deployment/media-media-api",
    "OnePasswordItem/media-api-llm-gateway",
    "PersistentVolumeClaim/media-artwork-cache",
    "Service/media-api",
    "ServiceMonitor/media-api-service-monitor",
    "Ingress/media-media-api-ingress-ingress",
    "OnePasswordItem/media-network-llm-gateway",
    "ServiceAccount/media-network",
    "Deployment/media-media-network",
    "Service/media-media-network-metrics-service",
    "ServiceMonitor/media-network-metrics-service-monitor",
    "Service/media-network-app-metrics",
    "ServiceMonitor/media-network-app-metrics-service-monitor",
    "ServiceAccount/media-files",
    "Deployment/media-media-files",
    "Service/media-media-files-metrics-service",
    "ServiceMonitor/media-files-metrics-service-monitor",
    "Service/media-files-app-metrics",
    "ServiceMonitor/media-files-app-metrics-service-monitor",
    "NetworkPolicy/media-media-api-netpol",
    "NetworkPolicy/media-media-network-netpol",
    "NetworkPolicy/media-media-files-netpol",
    "NetworkPolicy/media-media-postgresql-netpol",
  ];
  expect(
    rendered.map((resource) => `${resource.kind}/${resource.metadata.name}`),
  ).toEqual(expectedIdentities);
  for (const resource of rendered) {
    expect(resource.metadata.namespace).toBe("media");
  }

  const byId = new Map(
    rendered.map((resource) => [
      `${resource.kind}/${resource.metadata.name}`,
      resource,
    ]),
  );

  // Immutable Deployment selectors and matching pod template labels
  const expectedSelectors: readonly [string, string][] = [
    ["Deployment/media-media-api", "media-media-api-c88418ab"],
    ["Deployment/media-media-files", "media-media-files-c8cf6dd0"],
    ["Deployment/media-media-network", "media-media-network-c8f41f41"],
  ];
  for (const [id, addr] of expectedSelectors) {
    expect(byId.get(id)?.spec).toMatchObject({
      selector: { matchLabels: { "cdk8s.io/metadata.addr": addr } },
      template: {
        metadata: { labels: { "cdk8s.io/metadata.addr": addr } },
      },
    });
  }

  // Service/media-api selects the exact immutable label on Deployment/media-media-api
  expect(byId.get("Service/media-api")?.spec).toMatchObject({
    selector: { "cdk8s.io/metadata.addr": "media-media-api-c88418ab" },
  });

  // Shared ZFS PVC claim names mounted by media-files
  expect(byId.get("Deployment/media-media-files")?.spec).toMatchObject({
    template: {
      spec: {
        volumes: expect.arrayContaining([
          expect.objectContaining({
            persistentVolumeClaim: {
              claimName: "qbittorrent-hdd-pvc",
              readOnly: false,
            },
          }),
          expect.objectContaining({
            persistentVolumeClaim: {
              claimName: "plex-movies-hdd-pvc",
              readOnly: false,
            },
          }),
          expect.objectContaining({
            persistentVolumeClaim: {
              claimName: "plex-tv-hdd-pvc",
              readOnly: false,
            },
          }),
        ]),
      },
    },
  });

  // Protected PostgreSQL spec and Delete=false annotation
  expect(byId.get("postgresql/media-postgresql")).toMatchObject({
    metadata: {
      name: "media-postgresql",
      namespace: "media",
      annotations: { "argocd.argoproj.io/sync-options": "Delete=false" },
      labels: {
        "velero.io/backup": "enabled",
        "velero.io/exclude-from-backup": "false",
      },
    },
    spec: {
      numberOfInstances: 1,
      volume: { size: "32Gi", storageClass: "zfs-ssd" },
      databases: { media_db: "media" },
    },
  });

  // Deep equality with rendering inside legacy Chart("media")
  resetProbeRegistry();
  const legacyApp = new App();
  const legacyChart = new Chart(legacyApp, "media", {
    namespace: "media",
    disableResourceNameHashes: true,
  });
  createUnifiedMediaApplication(legacyChart, {
    image,
    claims: {
      movies: PersistentVolumeClaim.fromClaimName(
        legacyChart,
        "plex-movies-hdd-pvc",
        "plex-movies-hdd-pvc",
      ),
      tv: PersistentVolumeClaim.fromClaimName(
        legacyChart,
        "plex-tv-hdd-pvc",
        "plex-tv-hdd-pvc",
      ),
      downloads: PersistentVolumeClaim.fromClaimName(
        legacyChart,
        "qbittorrent-hdd-pvc",
        "qbittorrent-hdd-pvc",
      ),
    },
    plex: {
      serviceName: "media-plex-service",
      tokenSecret: Secret.fromSecretName(
        legacyChart,
        "plex-artwork-token",
        "media-plex-secrets",
      ),
    },
  });
  expect(activeChart.toJson()).toEqual(legacyChart.toJson());
});

function resources(selection = image, bindSelection = false) {
  const app = new App();
  const chart = new Chart(app, "media-app", {
    namespace: "media",
    disableResourceNameHashes: true,
  });
  const claims = {
    movies: new PersistentVolumeClaim(chart, "movies", {
      storage: Size.gibibytes(1),
    }),
    tv: new PersistentVolumeClaim(chart, "tv", { storage: Size.gibibytes(1) }),
    downloads: new PersistentVolumeClaim(chart, "downloads", {
      storage: Size.gibibytes(1),
    }),
  };
  createUnifiedMediaApplication(chart, {
    image: selection,
    claims,
    plex: {
      serviceName: "plex",
      tokenSecret: Secret.fromSecretName(chart, "plex-token", "plex-secret"),
    },
  });
  if (bindSelection) applyOrdinaryDeliveryImageBindings(app);
  prepareDockerHubPullSecrets(app);
  attachDockerHubPullSecrets(app);
  return z
    .array(
      z.object({
        kind: z.string(),
        automountServiceAccountToken: z.boolean().optional(),
        metadata: z.object({
          name: z.string(),
          labels: z.record(z.string(), z.string()).optional(),
        }),
        spec: z.unknown().optional(),
        rules: z.unknown().optional(),
        subjects: z.unknown().optional(),
      }),
    )
    .parse(chart.toJson());
}

test("all media deployments can pull their private images through the namespace reader secret", () => {
  const manifests = resources();
  expect(
    manifests.find(
      (resource) =>
        resource.kind === "OnePasswordItem" &&
        resource.metadata.name === "dockerhub-pull-media",
    ),
  ).toBeDefined();
  const deployments = manifests.filter(
    (resource) => resource.kind === "Deployment",
  );
  expect(deployments).toHaveLength(3);
  for (const deployment of deployments) {
    expect(deployment.spec).toMatchObject({
      template: {
        spec: { imagePullSecrets: [{ name: "dockerhub-pull-media" }] },
      },
    });
  }
});

test("unpublished media never opens the image gate", () => {
  expect(mediaImageReference(undefined)).toBeUndefined();
  expect(() =>
    mediaImageReference(
      `docker.io/shepherdjerred/media@sha256:${"0".repeat(64)}`,
    ),
  ).toThrow("immutable");
  expect(() => mediaImageReference("latest")).toThrow("immutable");
  expect(mediaImageReference(image)).toBe(image);
  expect(
    mediaImageReference("docker.io/shepherdjerred/media:delivery-recipe"),
  ).toBe("docker.io/shepherdjerred/media:delivery-recipe");
});

test("Delivery binds both the API and its migration to the selected Media artifact", () => {
  const manifests = resources(
    "docker.io/shepherdjerred/media:delivery-recipe",
    true,
  );
  const api = manifests.find(
    (resource) =>
      resource.kind === "Deployment" &&
      resource.metadata.name === "media-media-api",
  );
  expect(api).toBeDefined();
  const container = z.object({ name: z.string(), image: z.string() });
  const pod = z
    .object({
      template: z.object({
        spec: z.object({
          containers: z.array(container),
          initContainers: z.array(container),
        }),
      }),
    })
    .parse(api?.spec).template.spec;
  const selected =
    '{{ required `Delivery requires image:media` (get (get (.Values.delivery | default dict) "images" | default dict) "media") }}';
  expect(pod.containers).toContainEqual({ name: "media-api", image: selected });
  expect(pod.initContainers).toContainEqual({
    name: "prisma-migrate",
    image: selected,
  });
});

const ContainerEnvEntrySchema = z.object({
  name: z.string(),
  value: z.string().optional(),
  valueFrom: z
    .object({
      secretKeyRef: z
        .object({
          name: z.string(),
          key: z.string(),
          optional: z.boolean().optional(),
        })
        .optional(),
    })
    .optional(),
});

test("separates network credentials from writable media mounts", () => {
  const DeploymentSchema = z.object({
    template: z.object({
      spec: z.object({
        containers: z.array(
          z.object({
            env: z.array(ContainerEnvEntrySchema),
            volumeMounts: z.array(
              z.object({
                mountPath: z.string(),
                readOnly: z.boolean().optional(),
              }),
            ),
          }),
        ),
        automountServiceAccountToken: z.boolean(),
      }),
    }),
  });
  const manifests = resources();
  const bootstrap = manifests.find(
    (resource) =>
      resource.kind === "OnePasswordItem" &&
      resource.metadata.name.endsWith("media-config"),
  );
  expect(bootstrap).toBeDefined();
  const deployments = manifests.filter(
    (resource) => resource.kind === "Deployment",
  );
  expect(deployments).toHaveLength(3);
  for (const deployment of deployments) {
    const pod = DeploymentSchema.parse(deployment.spec).template.spec;
    expect(pod.automountServiceAccountToken).toBe(false);
    const container = pod.containers[0];
    expect(container).toBeDefined();
    const mounts = container?.volumeMounts ?? [];
    const env = container?.env.map((value) => value.name) ?? [];
    ["DISCORD_CLIENT_ID", "DISCORD_CLIENT_SECRET", "DISCORD_BOT_TOKEN"].forEach(
      (key) => {
        const binding = container?.env.find((entry) => entry.name === key);
        const expected =
          key === "DISCORD_BOT_TOKEN"
            ? deployment.metadata.name.endsWith("media-network")
            : deployment.metadata.name.endsWith("media-api");
        if (expected) {
          expect(binding).toMatchObject({
            valueFrom: {
              secretKeyRef: {
                name: "media-streambot-config",
                key: key === "DISCORD_BOT_TOKEN" ? "BOT_TOKEN" : key,
              },
            },
          });
          expect(binding?.value).toBeUndefined();
          expect(binding?.valueFrom?.secretKeyRef?.optional).not.toBe(true);
        } else expect(binding).toBeUndefined();
      },
    );
    if (deployment.metadata.name.endsWith("media-files")) {
      const serverBinding = container?.env.find(
        (value) => value.name === "PLEX_SERVER_MACHINE_ID",
      );
      expect(serverBinding).toMatchObject({
        valueFrom: {
          secretKeyRef: {
            name: bootstrap?.metadata.name,
            key: "PLEX_SERVER_MACHINE_ID",
          },
        },
      });
      expect(serverBinding?.valueFrom?.secretKeyRef?.optional).not.toBe(true);
      expect(mounts).toContainEqual(
        expect.objectContaining({ mountPath: "/downloads", readOnly: true }),
      );
      expect(mounts.map((mount) => mount.mountPath)).toEqual(
        expect.arrayContaining(["/data/movies", "/data/tv"]),
      );
      expect(env).not.toContain("QBITTORRENT_PASSWORD");
      expect(env).not.toContain("PLEX_SERVER_TOKEN");
      expect(env).not.toContain("MEDIA_CREDENTIAL_KEY");
      expect(env).not.toContain("MAIL_API_TOKEN");
      expect(env).not.toContain("TMDB_API_KEY");
    } else
      expect(mounts.map((mount) => mount.mountPath)).toEqual(
        deployment.metadata.name.endsWith("media-api")
          ? ["/var/cache/media-artwork", "/tmp", "/var/run/media-token-review"]
          : ["/tmp"],
      );
    if (deployment.metadata.name.endsWith("media-api")) {
      expect(container?.env).toContainEqual({
        name: "PLEX_SERVER_URL",
        value: "http://plex:32400",
      });
      expect(env).not.toContain("PLEX_SERVER_TOKEN");
    }
    if (deployment.metadata.name.endsWith("media-network")) {
      expect(env).toContain("TMDB_API_KEY");
      expect(env).toContain("MAIL_API_TOKEN");
      expect(container?.env).toContainEqual({
        name: "MAIL_API_URL",
        value: "http://mail.mail.svc.cluster.local:7371",
      });
    }
  }
});

test("only the network worker can reach Sonarr, Radarr and Maintainerr", () => {
  const manifests = resources();
  const specs = (kind: string) =>
    new Map(
      manifests
        .filter((resource) => resource.kind === kind)
        .map((resource) => [
          resource.metadata.name.replace(
            /^.*(media-(?:api|network|files)).*$/u,
            "$1",
          ),
          JSON.stringify(resource.spec),
        ]),
    );
  const deployments = specs("Deployment");
  const policies = specs("NetworkPolicy");
  for (const app of ["sonarr", "radarr"]) {
    const reference = JSON.stringify({
      key: `${app.toUpperCase()}_API_KEY`,
      name: `media-media-${app}-credential`,
    });
    expect(deployments.get("media-network")).toContain(reference);
    expect(deployments.get("media-api")).not.toContain(reference);
    expect(deployments.get("media-files")).not.toContain(reference);
  }
  for (const port of [8989, 7878, 6246]) {
    const rule = `"port":${String(port)}`;
    expect(policies.get("media-network")).toContain(rule);
    expect(policies.get("media-api")).not.toContain(rule);
    expect(policies.get("media-files")).not.toContain(rule);
  }
});

test("mounts the artwork cache from a backup-excluded volume and replaces the API pod rather than overlapping it", () => {
  const manifests = resources();
  expect(
    manifests.find(
      (resource) =>
        resource.kind === "PersistentVolumeClaim" &&
        resource.metadata.name === "media-artwork-cache",
    ),
  ).toMatchObject({
    metadata: {
      labels: {
        "velero.io/backup": "disabled",
        "velero.io/exclude-from-backup": "true",
      },
    },
    spec: {
      accessModes: ["ReadWriteOnce"],
      resources: { requests: { storage: "2Gi" } },
      storageClassName: "zfs-ssd-lz4",
    },
  });
  const api = manifests.find(
    (resource) =>
      resource.kind === "Deployment" &&
      resource.metadata.name === "media-media-api",
  );
  expect(api?.spec).toMatchObject({
    replicas: 1,
    strategy: { type: "Recreate" },
    template: {
      spec: {
        securityContext: { fsGroup: 1000 },
        volumes: expect.arrayContaining([
          expect.objectContaining({
            persistentVolumeClaim: expect.objectContaining({
              claimName: "media-artwork-cache",
            }),
          }),
        ]),
        containers: [
          expect.objectContaining({
            env: expect.arrayContaining([
              {
                name: "MEDIA_ARTWORK_CACHE_DIR",
                value: "/var/cache/media-artwork",
              },
            ]),
          }),
        ],
      },
    },
  });
});

test("declares protected PostgreSQL and denies files worker external network access", () => {
  const manifests = resources();
  expect(
    manifests.find((resource) => resource.kind === "postgresql"),
  ).toMatchObject({
    metadata: { labels: { "velero.io/backup": "enabled" } },
    spec: {
      volume: { storageClass: "zfs-ssd" },
      databases: { media_db: "media" },
    },
  });
  const policy = manifests.find(
    (resource) =>
      resource.kind === "NetworkPolicy" &&
      resource.metadata.name.endsWith("media-files-netpol"),
  );
  expect(policy).toBeDefined();
  const parsed = z
    .object({
      egress: z.array(
        z.object({ ports: z.array(z.object({ port: z.number() })) }),
      ),
    })
    .parse(policy?.spec);
  const ports = parsed.egress.flatMap((rule) =>
    rule.ports.map((port) => port.port),
  );
  expect(ports).toEqual(expect.arrayContaining([5432, 7233, 8080, 4318]));
  expect(ports).not.toContain(443);
  expect(ports).not.toContain(32_400);
  expect(ports).not.toContain(6443);
});

test("scopes LLM Gateway to the API and network worker and Support to the API only", () => {
  const manifests = resources();
  expect(manifests.filter((resource) => resource.kind === "Role")).toEqual([]);
  expect(
    manifests.filter((resource) => resource.kind === "RoleBinding"),
  ).toEqual([]);
  const EgressSchema = z.object({
    egress: z.array(
      z.object({ ports: z.array(z.object({ port: z.number() })) }),
    ),
  });
  for (const name of ["media-media-api-netpol", "media-media-network-netpol"]) {
    const policy = manifests.find(
      (resource) =>
        resource.kind === "NetworkPolicy" && resource.metadata.name === name,
    );
    const ports = EgressSchema.parse(policy?.spec).egress.flatMap((rule) =>
      rule.ports.map((port) => port.port),
    );
    expect(ports).toContain(7480);
    expect(ports.includes(7486)).toBe(name === "media-media-api-netpol");
    if (name === "media-media-network-netpol") {
      expect(ports).not.toContain(6443);
    }
  }
  const filesPolicy = manifests.find(
    (resource) =>
      resource.kind === "NetworkPolicy" &&
      resource.metadata.name === "media-media-files-netpol",
  );
  const filesPorts = EgressSchema.parse(filesPolicy?.spec).egress.flatMap(
    (rule) => rule.ports.map((port) => port.port),
  );
  expect(filesPorts).not.toContain(7480);
  expect(filesPorts).not.toContain(7486);

  const EnvSchema = z.object({
    template: z.object({
      spec: z.object({
        containers: z.array(
          z.object({
            env: z.array(ContainerEnvEntrySchema),
          }),
        ),
      }),
    }),
  });
  const envFor = (deploymentName: string) =>
    EnvSchema.parse(
      manifests.find(
        (resource) =>
          resource.kind === "Deployment" &&
          resource.metadata.name === deploymentName,
      )?.spec,
    ).template.spec.containers[0]?.env ?? [];

  for (const [deploymentName, caller, secretName] of [
    ["media-media-api", "media-api", "media-api-llm-gateway"],
    ["media-media-network", "media-network", "media-network-llm-gateway"],
  ] as const) {
    const env = envFor(deploymentName);
    expect(env).toContainEqual({
      name: "LLM_GATEWAY_URL",
      value: "http://llm-gateway.llm-gateway.svc.cluster.local:7480",
    });
    expect(env).toContainEqual({ name: "LLM_GATEWAY_CALLER", value: caller });
    expect(env).toContainEqual({
      name: "LLM_GATEWAY_API_KEY",
      valueFrom: {
        secretKeyRef: { name: secretName, key: "LLM_GATEWAY_API_KEY" },
      },
    });
  }
  expect(envFor("media-media-files").map((entry) => entry.name)).not.toContain(
    "LLM_GATEWAY_API_KEY",
  );
  expect(envFor("media-media-api")).toEqual(
    expect.arrayContaining([
      {
        name: "MEDIA_SUPPORT_URL",
        value: "http://support.support.svc.cluster.local:7486",
      },
      {
        name: "MEDIA_SUPPORT_TOKEN",
        valueFrom: { secretKeyRef: { name: "media-support", key: "password" } },
      },
    ]),
  );
  for (const worker of ["media-media-network", "media-media-files"]) {
    expect(
      envFor(worker).some(({ name }) => name.startsWith("MEDIA_SUPPORT_")),
    ).toBe(false);
  }
});

test("limits Media operator authentication to a credential mounted only in the API", () => {
  const manifests = resources();
  expect(
    manifests
      .filter(
        ({ kind, metadata }) =>
          kind === "ServiceAccount" &&
          ["media-api", "media-operator"].includes(metadata.name),
      )
      .map(({ metadata, automountServiceAccountToken }) => ({
        name: metadata.name,
        automountServiceAccountToken,
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  ).toEqual([
    { name: "media-api", automountServiceAccountToken: false },
    { name: "media-operator", automountServiceAccountToken: false },
  ]);
  expect(manifests.some(({ kind }) => kind.startsWith("ClusterRole"))).toBe(
    false,
  );
  const api = manifests.find(
    ({ kind, metadata }) =>
      kind === "Deployment" && metadata.name === "media-media-api",
  );
  const container = z.object({
    env: z.unknown(),
    volumeMounts: z.array(z.looseObject({ name: z.string() })),
  });
  const pod = z
    .object({
      template: z.object({
        spec: z.object({
          serviceAccountName: z.string(),
          automountServiceAccountToken: z.boolean(),
          volumes: z.array(z.unknown()),
          containers: z.array(container).length(1),
          initContainers: z.array(container).length(1),
        }),
      }),
    })
    .parse(api?.spec).template.spec;
  expect(pod).toMatchObject({
    serviceAccountName: "media-api",
    automountServiceAccountToken: false,
  });
  expect(pod.containers[0]?.env).toContainEqual({
    name: "MEDIA_OPERATOR_TOKEN_REVIEW",
    value: "true",
  });
  expect(pod.containers[0]?.volumeMounts).toContainEqual({
    name: "media-token-review",
    mountPath: "/var/run/media-token-review",
    readOnly: true,
  });
  expect(
    pod.initContainers[0]?.volumeMounts.map(({ name }) => name),
  ).not.toContain("media-token-review");
  expect(pod.volumes).toContainEqual({
    name: "media-token-review",
    projected: {
      defaultMode: 0o440,
      sources: [
        { serviceAccountToken: { path: "token", expirationSeconds: 600 } },
        {
          configMap: {
            name: "kube-root-ca.crt",
            items: [{ key: "ca.crt", path: "ca.crt" }],
          },
        },
      ],
    },
  });
});

test("isolates Prometheus metrics onto port 7354 separate from household HTTP port 7352", () => {
  const manifests = resources();
  const api = manifests.find(
    ({ kind, metadata }) =>
      kind === "Deployment" && metadata.name === "media-media-api",
  );
  expect(api?.spec).toMatchObject({
    template: {
      spec: {
        containers: [
          expect.objectContaining({
            ports: [
              { name: "http", containerPort: 7352 },
              { name: "metrics", containerPort: 7354 },
            ],
            env: expect.arrayContaining([
              { name: "PORT", value: "7352" },
              { name: "METRICS_PORT", value: "7354" },
            ]),
          }),
        ],
      },
    },
  });
  const service = manifests.find(
    ({ kind, metadata }) => kind === "Service" && metadata.name === "media-api",
  );
  expect(service?.spec).toMatchObject({
    ports: [
      { name: "http", port: 7352 },
      { name: "metrics", port: 7354 },
    ],
  });
  const monitor = manifests.find(
    ({ kind, metadata }) =>
      kind === "ServiceMonitor" &&
      metadata.name === "media-api-service-monitor",
  );
  expect(monitor?.spec).toMatchObject({
    endpoints: [{ port: "metrics" }],
  });
  const ingress = manifests.find(
    ({ kind, metadata }) =>
      kind === "Ingress" && metadata.name === "media-media-api-ingress-ingress",
  );
  expect(ingress?.spec).toMatchObject({
    defaultBackend: {
      service: { name: "media-api", port: { number: 7352 } },
    },
  });
  const networkPolicy = manifests.find(
    ({ kind, metadata }) =>
      kind === "NetworkPolicy" && metadata.name === "media-media-api-netpol",
  );
  expect(networkPolicy?.spec).toMatchObject({
    ingress: [
      {
        from: [
          {
            namespaceSelector: {
              matchLabels: { "kubernetes.io/metadata.name": "tailscale" },
            },
          },
          {
            namespaceSelector: {
              matchLabels: { "kubernetes.io/metadata.name": "prometheus" },
            },
            podSelector: {
              matchLabels: {
                "app.kubernetes.io/name": "prometheus-blackbox-exporter",
              },
            },
          },
        ],
        ports: [{ protocol: "TCP", port: 7352 }],
      },
      {
        from: [
          {
            namespaceSelector: {
              matchLabels: { "kubernetes.io/metadata.name": "prometheus" },
            },
            podSelector: {
              matchLabels: { "app.kubernetes.io/name": "prometheus" },
            },
          },
        ],
        ports: [{ protocol: "TCP", port: 7354 }],
      },
    ],
  });
});
