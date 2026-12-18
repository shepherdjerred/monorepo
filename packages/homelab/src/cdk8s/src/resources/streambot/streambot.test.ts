import { beforeAll, describe, expect, it } from "vitest";
import { App } from "cdk8s";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { createMediaChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/media/media.ts";

// streambot is the from-scratch rewrite (packages/streambot), deployed in the `media` namespace so
// it can read-only mount the movies/tv libraries. This guards that wiring: first-party ghcr image,
// non-root, read-only library mounts, and NO leftover writable yt-dlp `scripts` dir (the old
// upstream-image bug — yt-dlp/ffmpeg are now baked into the first-party image).
const STREAMBOT_MOVIES = "/media/movies";
const STREAMBOT_TV = "/media/tv";
const LEGACY_SCRIPTS_PATH = "/home/bots/StreamBot/scripts";

const VolumeMountSchema = z
  .object({
    name: z.string(),
    mountPath: z.string(),
    readOnly: z.boolean().optional(),
  })
  .loose();

const EnvVarSchema = z
  .object({ name: z.string(), value: z.string().optional() })
  .loose();

const ContainerSchema = z
  .object({
    image: z.string().optional(),
    volumeMounts: z.array(VolumeMountSchema).optional(),
    env: z.array(EnvVarSchema).optional(),
    securityContext: z
      .object({ runAsUser: z.number().optional() })
      .loose()
      .optional(),
  })
  .loose();

const DeploymentSchema = z
  .object({
    kind: z.literal("Deployment"),
    metadata: z.object({ name: z.string().optional() }).loose().optional(),
    spec: z
      .object({
        strategy: z.object({ type: z.string().optional() }).loose().optional(),
        template: z
          .object({
            spec: z.object({ containers: z.array(ContainerSchema) }).loose(),
          })
          .loose(),
      })
      .loose(),
  })
  .loose();

const PvcSchema = z
  .object({
    kind: z.literal("PersistentVolumeClaim"),
    metadata: z.object({ name: z.string().optional() }).loose().optional(),
    spec: z
      .object({
        accessModes: z.array(z.string()).optional(),
        storageClassName: z.string().optional(),
      })
      .loose()
      .optional(),
  })
  .loose();

function parseSynthesizedDocuments(yamlContent: string): unknown[] {
  return yamlContent
    .split(/^---$/m)
    .map((doc) => doc.trim())
    .filter((doc) => doc.length > 0)
    .map((document): unknown => parseYaml(document));
}

async function synthMediaDocuments(): Promise<unknown[]> {
  const app = new App({ outdir: ".test-synth-streambot-media" });
  await createMediaChart(app);
  return parseSynthesizedDocuments(app.synthYaml());
}

async function getStreambotDeployment(): Promise<
  z.infer<typeof DeploymentSchema>
> {
  for (const document of await synthMediaDocuments()) {
    const result = DeploymentSchema.safeParse(document);
    if (result.success && result.data.metadata?.name === "media-streambot") {
      return result.data;
    }
  }
  throw new Error(
    "streambot Deployment was not synthesized into the media chart",
  );
}

async function getStatePvc(): Promise<z.infer<typeof PvcSchema>> {
  for (const document of await synthMediaDocuments()) {
    const result = PvcSchema.safeParse(document);
    if (
      result.success &&
      result.data.metadata?.name === "streambot-state-pvc"
    ) {
      return result.data;
    }
  }
  throw new Error(
    "streambot-state-pvc was not synthesized into the media chart",
  );
}

const STREAMBOT_STATE = "/state";

describe("streambot deployment (media namespace)", () => {
  let deployment: z.infer<typeof DeploymentSchema>;
  let container: z.infer<typeof ContainerSchema>;

  beforeAll(async () => {
    deployment = await getStreambotDeployment();
    const firstContainer = deployment.spec.template.spec.containers[0];
    if (firstContainer === undefined) {
      throw new Error("Expected the Streambot deployment to have a container");
    }
    container = firstContainer;
  });

  it("boots the public remote with a required OAuth credential and HTTP health probes", () => {
    const oauthVariable = z
      .object({
        valueFrom: z.object({
          secretKeyRef: z.object({
            name: z.string(),
            key: z.string(),
            optional: z.boolean().optional(),
          }),
        }),
      })
      .parse(
        container.env?.find((entry) => entry.name === "DISCORD_CLIENT_SECRET"),
      );
    expect(oauthVariable.valueFrom.secretKeyRef).toMatchObject({
      name: "media-streambot-config",
      key: "DISCORD_CLIENT_SECRET",
    });
    expect(oauthVariable.valueFrom.secretKeyRef.optional).not.toBe(true);
    const HttpProbeSchema = z.object({
      httpGet: z.object({ path: z.string(), port: z.number() }),
    });
    const probes = z
      .object({
        livenessProbe: HttpProbeSchema,
        readinessProbe: HttpProbeSchema,
        startupProbe: HttpProbeSchema,
      })
      .parse(container);
    expect(probes.livenessProbe.httpGet).toEqual({
      path: "/healthz",
      port: 8080,
    });
    expect(probes.readinessProbe.httpGet).toEqual({
      path: "/readyz",
      port: 8080,
    });
    expect(probes.startupProbe.httpGet).toEqual({
      path: "/readyz",
      port: 8080,
    });
  });

  it("uses the first-party ghcr image", () => {
    const image = container.image;
    if (image === undefined) throw new Error("Expected a Streambot image");
    expect(image.startsWith("docker.io/shepherdjerred/streambot:")).toBe(true);
    // Voice ships enabled; the env flag is the single GitOps rollback knob.
    expect(container.env).toContainEqual(
      expect.objectContaining({
        name: "VOICE_ASSISTANT_ENABLED",
        value: "true",
      }),
    );
    expect(container.env).not.toContainEqual(
      expect.objectContaining({ name: "VOICE_MODEL" }),
    );
    // The dedicated streambot-openai item syncs to a secret; the key must arrive via
    // secretKeyRef, never as a literal env value.
    const EnvFromSecretSchema = z.object({
      name: z.string(),
      valueFrom: z.object({
        secretKeyRef: z.object({ key: z.string() }),
      }),
    });
    const openAiKey = EnvFromSecretSchema.parse(
      (container.env ?? []).find((entry) => entry.name === "OPENAI_API_KEY"),
    );
    expect(openAiKey.valueFrom.secretKeyRef.key).toBe("OPENAI_API_KEY");
  });

  it("reuses Plex's required secret and in-cluster service for artwork", () => {
    const env = new Map(
      (container.env ?? []).map((variable) => [variable.name, variable]),
    );
    expect(env.get("PLEX_BASE_URL")?.value).toBe(
      "http://media-plex-service.media.svc.cluster.local:32400",
    );
    const reference = z
      .object({
        valueFrom: z.object({
          secretKeyRef: z.object({
            name: z.string(),
            key: z.string(),
            optional: z.boolean().optional(),
          }),
        }),
      })
      .parse(env.get("PLEX_TOKEN"));
    expect(reference.valueFrom.secretKeyRef).toMatchObject({
      name: "media-plex-secrets",
      key: "password",
    });
    expect(reference.valueFrom.secretKeyRef.optional).not.toBe(true);
    expect(env.get("PLEX_TOKEN")?.value).toBeUndefined();
  });

  it("exports voice telemetry and private captures to in-cluster backends", () => {
    const env = new Map(
      (container.env ?? []).map((variable) => [variable.name, variable]),
    );
    expect(env.get("ANALYTICS_WRITE_TOKEN")?.value).toMatch(/^sjw_/u);
    expect(env.get("ANALYTICS_INGEST_URL")?.value).toBe(
      "http://analytics-ingest.analytics.svc.cluster.local:7461",
    );
    expect(env.get("TELEMETRY_ENABLED")?.value).toBe("true");
    expect(env.get("TELEMETRY_SERVICE_NAME")?.value).toBe("streambot");
    expect(env.get("OTLP_ENDPOINT")?.value).toBe(
      "http://alloy-gateway.alloy-gateway.svc.cluster.local:4318",
    );
    expect(env.get("LOKI_OTLP_ENDPOINT")?.value).toBe(
      "http://loki-gateway.loki/otlp/v1/logs",
    );
    expect(env.get("VOICE_CAPTURE_ENABLED")?.value).toBe("true");
    expect(env.get("VOICE_CAPTURE_BUCKET")?.value).toBe(
      "streambot-voice-captures",
    );
    expect(env.get("S3_ENDPOINT")?.value).toBe(
      "http://seaweedfs-s3.seaweedfs.svc.cluster.local:8333",
    );
    expect(env.get("S3_FORCE_PATH_STYLE")?.value).toBe("true");

    const EnvFromSecretSchema = z.object({
      name: z.string(),
      valueFrom: z.object({
        secretKeyRef: z.object({ key: z.string(), name: z.string() }),
      }),
    });
    const accessKey = EnvFromSecretSchema.parse(env.get("AWS_ACCESS_KEY_ID"));
    const secretKey = EnvFromSecretSchema.parse(
      env.get("AWS_SECRET_ACCESS_KEY"),
    );
    expect(accessKey.valueFrom.secretKeyRef.key).toBe(
      "SEAWEEDFS_ACCESS_KEY_ID",
    );
    expect(secretKey.valueFrom.secretKeyRef.key).toBe(
      "SEAWEEDFS_SECRET_ACCESS_KEY",
    );
    expect(accessKey.valueFrom.secretKeyRef.name).toBe(
      secretKey.valueFrom.secretKeyRef.name,
    );
  });

  it("runs as the non-root user", () => {
    expect(container.securityContext?.runAsUser).toBe(1000);
  });

  it("mounts the movies and tv libraries read-only", () => {
    const mounts = container.volumeMounts ?? [];
    const movies = mounts.find((mount) => mount.mountPath === STREAMBOT_MOVIES);
    const tv = mounts.find((mount) => mount.mountPath === STREAMBOT_TV);
    expect(movies?.readOnly).toBe(true);
    expect(tv?.readOnly).toBe(true);
  });

  it("does not carry the legacy writable yt-dlp scripts mount", () => {
    const mounts = container.volumeMounts ?? [];
    expect(
      mounts.some((mount) => mount.mountPath === LEGACY_SCRIPTS_PATH),
    ).toBe(false);
  });

  it("mounts the resume-state volume writable at /state", () => {
    const mounts = container.volumeMounts ?? [];
    const state = mounts.find((mount) => mount.mountPath === STREAMBOT_STATE);
    expect(state).toBeDefined();
    // Must be writable (default / not readOnly) so the bot can persist resume state.
    expect(state?.readOnly ?? false).toBe(false);
  });

  it("sets STATE_DIR to the persistent /state mount", () => {
    const stateDir = (container.env ?? []).find(
      (variable) => variable.name === "STATE_DIR",
    );
    expect(stateDir?.value).toBe(STREAMBOT_STATE);
  });

  it("wires TMDB_API_KEY as a required secret ref (no optional secrets; missing field fails the pod)", () => {
    const EnvFromSecretSchema = z.object({
      name: z.string(),
      valueFrom: z.object({
        secretKeyRef: z.object({
          key: z.string(),
          optional: z.boolean().optional(),
        }),
      }),
    });
    const tmdb = (container.env ?? []).find(
      (variable) => variable.name === "TMDB_API_KEY",
    );
    const parsed = EnvFromSecretSchema.parse(tmdb);
    expect(parsed.valueFrom.secretKeyRef.key).toBe("TMDB_API_KEY");
    // Required: cdk8s omits the `optional` field entirely when not optional.
    expect(parsed.valueFrom.secretKeyRef.optional).toBeUndefined();
  });

  it("provisions a ReadWriteOnce state PVC", async () => {
    const pvc = await getStatePvc();
    expect(pvc.spec?.accessModes).toEqual(["ReadWriteOnce"]);
  });

  it("keeps the Recreate strategy so the RWO state PVC detaches before reattach", () => {
    // A RollingUpdate would briefly run two pods, multi-attach-conflicting the RWO state PVC.
    expect(deployment.spec.strategy?.type).toBe("Recreate");
  });
});

describe("streambot stream-idle reading", () => {
  const DocumentSchema = z
    .object({
      kind: z.string(),
      metadata: z.object({ name: z.string() }).loose(),
      spec: z
        .object({
          ingress: z.array(z.unknown()).optional(),
          ports: z.array(z.object({ port: z.number() }).loose()).optional(),
        })
        .loose(),
    })
    .loose();

  async function rendered(kind: string, name: string) {
    const documents = await synthMediaDocuments();
    const match = documents
      .map((document) => DocumentSchema.safeParse(document))
      .find(
        (parsed) =>
          parsed.success &&
          parsed.data.kind === kind &&
          parsed.data.metadata.name === name,
      );
    if (match?.success !== true) throw new Error(`Missing ${kind} ${name}`);
    return match.data;
  }

  it("admits only the Delivery worker to the metrics port that serves /busy", async () => {
    const policy = await rendered(
      "NetworkPolicy",
      "streambot-busy-ingress-policy",
    );
    expect(policy.spec.ingress).toEqual([
      {
        from: [
          {
            namespaceSelector: {
              matchLabels: { "kubernetes.io/metadata.name": "temporal" },
            },
            podSelector: { matchLabels: { component: "delivery-worker" } },
          },
        ],
        ports: [{ port: 9466, protocol: "TCP" }],
      },
    ]);
    // The Delivery activity reads http://streambot-metrics.media.svc.cluster.local:9466/busy.
    const service = await rendered("Service", "streambot-metrics");
    expect(service.spec.ports?.map(({ port }) => port)).toEqual([9466]);
  });
});
