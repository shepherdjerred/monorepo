import { beforeAll, describe, expect, it } from "vitest";
import { App } from "cdk8s";
import { parseAllDocuments } from "yaml";
import { z } from "zod";
import { setupCharts } from "@shepherdjerred/homelab/cdk8s/src/setup-charts.ts";
import { ContainerEnvSchema } from "@shepherdjerred/homelab/cdk8s/src/testing/container-env-schema.ts";

const RuleSchema = z.object({
  apiGroups: z.array(z.string()).optional(),
  resources: z.array(z.string()).optional(),
  verbs: z.array(z.string()).optional(),
});

const ResourceSchema = z.object({
  kind: z.string(),
  metadata: z
    .object({
      name: z.string().optional(),
      namespace: z.string().optional(),
      annotations: z.record(z.string(), z.string()).optional(),
    })
    .optional(),
  spec: z
    .object({
      itemPath: z.string().optional(),
    })
    .loose()
    .optional(),
  data: z.record(z.string(), z.string()).optional(),
  rules: z.array(RuleSchema).optional(),
  roleRef: z.object({ kind: z.string(), name: z.string() }).optional(),
  subjects: z
    .array(
      z.object({
        kind: z.string(),
        name: z.string(),
        namespace: z.string().optional(),
      }),
    )
    .optional(),
});

const HttpProbeSchema = z.object({
  failureThreshold: z.number(),
  httpGet: z.object({
    path: z.string(),
    port: z.union([z.string(), z.number()]),
  }),
  periodSeconds: z.number(),
});

const DeploymentSchema = z.object({
  kind: z.literal("Deployment"),
  metadata: z.object({
    name: z.string(),
    annotations: z.record(z.string(), z.string()).optional(),
  }),
  spec: z.object({
    replicas: z.number(),
    strategy: z.object({ type: z.string() }).loose(),
    template: z.object({
      metadata: z.object({ labels: z.record(z.string(), z.string()) }),
      spec: z.object({
        automountServiceAccountToken: z.boolean(),
        containers: z.array(
          z.object({
            env: ContainerEnvSchema,
            livenessProbe: HttpProbeSchema,
            name: z.string(),
            ports: z.array(z.object({ containerPort: z.number() })),
            readinessProbe: HttpProbeSchema,
            resources: z.object({
              limits: z
                .object({
                  cpu: z.string().optional(),
                  memory: z.string().optional(),
                })
                .optional(),
              requests: z.object({ cpu: z.string(), memory: z.string() }),
            }),
            startupProbe: HttpProbeSchema,
          }),
        ),
        serviceAccountName: z.string(),
      }),
    }),
  }),
});

type SynthesizedDeployment = z.infer<typeof DeploymentSchema>;

let cachedYaml = "";
let cachedResources: z.infer<typeof ResourceSchema>[] = [];
let cachedDeployments: SynthesizedDeployment[] = [];

function parseResourcesUncached(
  yaml: string,
): z.infer<typeof ResourceSchema>[] {
  const resources: z.infer<typeof ResourceSchema>[] = [];
  for (const document of parseAllDocuments(yaml)) {
    const parsed = ResourceSchema.safeParse(document.toJSON());
    if (parsed.success) {
      resources.push(parsed.data);
    }
  }
  return resources;
}

function parseDeploymentsUncached(yaml: string): SynthesizedDeployment[] {
  const deployments: SynthesizedDeployment[] = [];
  for (const document of parseAllDocuments(yaml)) {
    const parsed = DeploymentSchema.safeParse(document.toJSON());
    if (parsed.success) {
      deployments.push(parsed.data);
    }
  }
  return deployments;
}

beforeAll(async () => {
  const app = new App({ outdir: ".test-synth" });
  await setupCharts(app);
  cachedYaml = app.synthYaml();
  cachedResources = parseResourcesUncached(cachedYaml);
  cachedDeployments = parseDeploymentsUncached(cachedYaml);
}, 30_000);

function synthesizeApp(): Promise<string> {
  return Promise.resolve(cachedYaml);
}

function parseResources(yaml: string): z.infer<typeof ResourceSchema>[] {
  return yaml === cachedYaml ? cachedResources : parseResourcesUncached(yaml);
}

function parseDeployments(yaml: string): SynthesizedDeployment[] {
  return yaml === cachedYaml
    ? cachedDeployments
    : parseDeploymentsUncached(yaml);
}

function requireDeployment(
  deployments: SynthesizedDeployment[],
  name: string,
): SynthesizedDeployment {
  const deployment = deployments.find(
    (candidate) => candidate.metadata.name === name,
  );
  if (deployment === undefined) {
    throw new Error(`Missing synthesized Deployment ${name}`);
  }
  return deployment;
}

function requireResource(
  resources: z.infer<typeof ResourceSchema>[],
  kind: string,
  name: string,
) {
  const resource = resources.find(
    (candidate) => candidate.kind === kind && candidate.metadata?.name === name,
  );
  if (resource === undefined) {
    throw new Error(`Missing synthesized ${kind} ${name}`);
  }
  return resource;
}

function envValue(
  deployment: SynthesizedDeployment,
  name: string,
): string | undefined {
  return deployment.spec.template.spec.containers[0]?.env.find(
    (variable) => variable.name === name,
  )?.value;
}

function envNames(deployment: SynthesizedDeployment): Set<string> {
  return new Set(
    deployment.spec.template.spec.containers[0]?.env.map(
      (variable) => variable.name,
    ),
  );
}

describe("temporal homelab audit tooling configuration", () => {
  it("injects Woodpecker, Errors and trusted ArgoCD configuration", async () => {
    const yaml = await synthesizeApp();

    expect(yaml).toContain("name: ERRORS_URL");
    expect(yaml).toContain(
      "value: http://errors.errors.svc.cluster.local:7370",
    );
    expect(yaml).toContain("name: WOODPECKER_TOKEN");
    expect(yaml).toContain("name: WOODPECKER_REPO_ID");
    expect(yaml).toContain("name: WOODPECKER_URL");
    expect(yaml).toContain("value: https://woodpecker.sjer.red");
    expect(yaml).toContain("name: ARGOCD_SERVER");
    expect(yaml).toContain("value: argocd.sjer.red");
    // Homelab-audit S3 archiving is unused; HOMELAB_AUDIT_ARCHIVE_* env vars are
    // intentionally not wired (no dead optional secret).
    expect(yaml).not.toContain("name: HOMELAB_AUDIT_ARCHIVE_BUCKET");
  });

  it("wires Starlight and SeaweedFS for the Discord archive", async () => {
    const yaml = await synthesizeApp();

    expect(yaml).toContain(
      "itemPath: vaults/v64ocnykdqju4ui6j6pua56xw4/items/cmp6si6n5syhr4smxew3qfcmfi",
    );
    expect(yaml).toContain("name: GLITTER_DISCORD_TOKEN");
    // Guild IDs, slugs and denylists are committed profile configuration.
    for (const retired of [
      "GLITTER_DISCORD_GUILD_ID",
      "GLITTER_DISCORD_GUILD_SLUG",
      "GLITTER_DISCORD_DENYLIST_CHANNEL_IDS",
      "GLITTER_CORPUS_S3_ENDPOINT",
      "GLITTER_CORPUS_S3_ACCESS_KEY_ID",
      "GLITTER_CORPUS_S3_SECRET_ACCESS_KEY",
      "GLITTER_CORPUS_S3_REGION",
    ]) {
      expect(yaml).not.toContain(`name: ${retired}`);
    }
    expect(yaml).toContain("name: DISCORD_ARCHIVE_S3_ENDPOINT");
    expect(yaml).toContain("name: DISCORD_ARCHIVE_S3_ACCESS_KEY_ID");
    expect(yaml).toContain("name: DISCORD_ARCHIVE_S3_SECRET_ACCESS_KEY");
    expect(yaml).toContain("name: DISCORD_ARCHIVE_S3_BUCKET");
    expect(yaml).toContain("value: discord-archive");
    expect(yaml).toContain("name: GLITTER_CORPUS_S3_BUCKET");
    expect(yaml).toContain("value: glitter-discord-corpus");
    expect(yaml).not.toContain("name: GLITTER_CORPUS_R2_");
  });
});

describe("temporal homelab audit tooling worker topology", () => {
  it("does not synthesize retired default-worker resources", async () => {
    const yaml = await synthesizeApp();
    const resources = parseResources(yaml);
    const names = resources.flatMap((resource) =>
      resource.metadata?.name === undefined ? [] : [resource.metadata.name],
    );

    expect(names).not.toContain("temporal-worker");
    expect(names).not.toContain("temporal-worker-metrics");
    expect(names).not.toContain("temporal-worker-app-metrics");
    expect(names).not.toContain("temporal-worker-netpol");
    expect(names).not.toContain("temporal-legacy-worker-scout-beta-netpol");
    expect(
      names.some(
        (name) =>
          name.includes("legacy-worker") || name.includes("core-worker"),
      ),
    ).toBe(false);

    const deployments = parseDeployments(yaml);
    expect(
      deployments.some(
        (deployment) =>
          deployment.spec.template.metadata.labels["component"] ===
          "legacy-worker",
      ),
    ).toBe(false);
    expect(
      deployments.some(
        (deployment) =>
          deployment.spec.template.metadata.labels["component"] ===
          "core-worker",
      ),
    ).toBe(false);
  });

  it("isolates infra, agent, and both Glitter queues behind event-loop health probes", async () => {
    const yaml = await synthesizeApp();
    const deployments = parseDeployments(yaml);
    const resources = parseResources(yaml);
    const infra = requireDeployment(
      deployments,
      "temporal-temporal-infra-worker",
    );
    const gateway = requireDeployment(deployments, "temporal-temporal-gateway");
    const home = requireDeployment(
      deployments,
      "temporal-temporal-home-worker",
    );
    const reports = requireDeployment(
      deployments,
      "temporal-temporal-reports-worker",
    );
    const agent = requireDeployment(
      deployments,
      "temporal-temporal-agent-worker",
    );
    const glitterCorpus = requireDeployment(
      deployments,
      "temporal-temporal-discord-archive-worker",
    );
    const glitterContext = requireDeployment(
      deployments,
      "temporal-temporal-glitter-context-worker",
    );

    expect(envValue(infra, "TEMPORAL_WORKER_ROLE")).toBe("infra");
    expect(envValue(gateway, "TEMPORAL_WORKER_ROLE")).toBe("control");
    expect(envValue(gateway, "SLEEP_WEBHOOK_PORT")).toBe("9469");
    expect(gateway.metadata).toMatchObject({
      annotations: { "argocd.argoproj.io/sync-wave": "2" },
    });
    expect(
      requireResource(resources, "ServiceAccount", "temporal-gateway").metadata,
    ).toMatchObject({
      annotations: { "argocd.argoproj.io/sync-wave": "2" },
    });
    expect(envValue(home, "TEMPORAL_WORKER_ROLE")).toBe("home");
    expect(envValue(reports, "TEMPORAL_WORKER_ROLE")).toBe("reports");
    expect(envValue(agent, "TEMPORAL_WORKER_ROLE")).toBe("agent");
    expect(envValue(glitterCorpus, "TEMPORAL_WORKER_ROLE")).toBe(
      "discord-archive",
    );
    expect(envValue(glitterContext, "TEMPORAL_WORKER_ROLE")).toBe(
      "glitter-context",
    );

    const infraContainer = infra.spec.template.spec.containers[0];
    const gatewayContainer = gateway.spec.template.spec.containers[0];
    const homeContainer = home.spec.template.spec.containers[0];
    const reportsContainer = reports.spec.template.spec.containers[0];
    const agentContainer = agent.spec.template.spec.containers[0];
    const glitterCorpusContainer =
      glitterCorpus.spec.template.spec.containers[0];
    const glitterContextContainer =
      glitterContext.spec.template.spec.containers[0];
    if (
      infraContainer === undefined ||
      gatewayContainer === undefined ||
      homeContainer === undefined ||
      reportsContainer === undefined ||
      agentContainer === undefined ||
      glitterCorpusContainer === undefined ||
      glitterContextContainer === undefined
    ) {
      throw new Error("Temporal worker Deployments require one container");
    }

    for (const probe of [
      infraContainer.startupProbe,
      infraContainer.livenessProbe,
      infraContainer.readinessProbe,
      gatewayContainer.startupProbe,
      gatewayContainer.livenessProbe,
      gatewayContainer.readinessProbe,
      homeContainer.startupProbe,
      homeContainer.livenessProbe,
      homeContainer.readinessProbe,
      reportsContainer.startupProbe,
      reportsContainer.livenessProbe,
      reportsContainer.readinessProbe,
      agentContainer.startupProbe,
      agentContainer.livenessProbe,
      agentContainer.readinessProbe,
      glitterCorpusContainer.startupProbe,
      glitterCorpusContainer.livenessProbe,
      glitterCorpusContainer.readinessProbe,
      glitterContextContainer.startupProbe,
      glitterContextContainer.livenessProbe,
      glitterContextContainer.readinessProbe,
    ]) {
      expect(probe.httpGet).toEqual({ path: "/healthz", port: 9465 });
    }

    expect(infraContainer.ports.map((port) => port.containerPort)).toEqual([
      9464, 9465,
    ]);
    expect(gatewayContainer.ports.map((port) => port.containerPort)).toEqual([
      9464, 9465, 9466, 9467, 9468, 9469,
    ]);
    expect(homeContainer.ports.map((port) => port.containerPort)).toEqual([
      9464, 9465,
    ]);
    expect(reportsContainer.ports.map((port) => port.containerPort)).toEqual([
      9464, 9465,
    ]);
    expect(agentContainer.ports.map((port) => port.containerPort)).toEqual([
      9464, 9465,
    ]);
    for (const glitterContainer of [
      glitterCorpusContainer,
      glitterContextContainer,
    ]) {
      expect(glitterContainer.ports.map((port) => port.containerPort)).toEqual([
        9464, 9465,
      ]);
    }

    expect(yaml).toContain("name: temporal-worker-sleep-webhook");
    expect(yaml).toContain("https://temporal-sleep.sjer.red/healthz");
    expect(yaml).toContain("name: SLEEP_WEBHOOK_TOKEN");
  });
});

describe("Temporal domain worker isolation", () => {
  it("gives each Glitter worker exact resources, credentials, and token isolation", async () => {
    const deployments = parseDeployments(await synthesizeApp());
    const corpus = requireDeployment(
      deployments,
      "temporal-temporal-discord-archive-worker",
    );
    const context = requireDeployment(
      deployments,
      "temporal-temporal-glitter-context-worker",
    );

    expect(corpus.spec).toMatchObject({
      replicas: 1,
      strategy: { type: "Recreate" },
    });
    expect(context.spec).toMatchObject({
      replicas: 1,
      strategy: { type: "Recreate" },
    });
    expect(corpus.spec.template.spec).toMatchObject({
      automountServiceAccountToken: false,
      serviceAccountName: "temporal-discord-archive-worker",
    });
    expect(context.spec.template.spec).toMatchObject({
      automountServiceAccountToken: false,
      serviceAccountName: "temporal-glitter-context-worker",
    });
    expect(corpus.spec.template.metadata.labels["component"]).toBe(
      "discord-archive-worker",
    );
    expect(context.spec.template.metadata.labels["component"]).toBe(
      "glitter-context-worker",
    );
    expect(corpus.spec.template.spec.containers[0]?.resources).toEqual({
      limits: { cpu: "1", memory: "4096Mi" },
      requests: { cpu: "250m", memory: "352Mi" },
    });
    expect(context.spec.template.spec.containers[0]?.resources).toEqual({
      limits: { cpu: "2", memory: "6144Mi" },
      requests: { cpu: "250m", memory: "320Mi" },
    });

    const corpusEnv = envNames(corpus);
    const contextEnv = envNames(context);
    expect(corpusEnv).toContain("GLITTER_DISCORD_TOKEN");
    expect(contextEnv).not.toContain("GLITTER_DISCORD_TOKEN");
    // The Storm's Server Bridge token reaches only the archive worker, from the
    // same `storm-discord-bot` Secret the infra worker already mounts.
    expect(
      corpus.spec.template.spec.containers[0]?.env.find(
        (variable) => variable.name === "STORM_DISCORD_BOT_TOKEN",
      )?.valueFrom?.secretKeyRef,
    ).toEqual({ key: "DISCORD_BOT_TOKEN", name: "storm-discord-bot" });
    expect(contextEnv).not.toContain("STORM_DISCORD_BOT_TOKEN");
    // Daily TSMC stats go to Analytics' internal ingest with its bearer token;
    // the Glitter context worker publishes nothing.
    const corpusContainerEnv = corpus.spec.template.spec.containers[0]?.env;
    expect(
      corpusContainerEnv?.find((variable) => variable.name === "ANALYTICS_URL")
        ?.value,
    ).toBe("http://analytics.analytics.svc.cluster.local:7460");
    expect(
      corpusContainerEnv?.find(
        (variable) => variable.name === "ANALYTICS_INTERNAL_TOKEN",
      )?.valueFrom?.secretKeyRef,
    ).toEqual({
      key: "ANALYTICS_INTERNAL_TOKEN",
      name: "analytics-internal-auth",
    });
    expect(contextEnv).not.toContain("ANALYTICS_URL");
    expect(contextEnv).not.toContain("ANALYTICS_INTERNAL_TOKEN");
    expect(corpusEnv).toContain("DISCORD_ARCHIVE_S3_BUCKET");
    expect(corpusEnv).toContain("GLITTER_CORPUS_S3_BUCKET");
    // The context worker reads the Glitter bucket only; it has no archive
    // bucket and no Discord credential.
    expect(contextEnv).toContain("GLITTER_CORPUS_S3_BUCKET");
    expect(contextEnv).not.toContain("DISCORD_ARCHIVE_S3_BUCKET");
    for (const retired of [
      "GLITTER_DISCORD_GUILD_ID",
      "GLITTER_DISCORD_GUILD_SLUG",
      "GLITTER_DISCORD_DENYLIST_CHANNEL_IDS",
    ]) {
      expect(corpusEnv).not.toContain(retired);
      expect(contextEnv).not.toContain(retired);
    }
    for (const required of [
      "LLM_GATEWAY_API_KEY",
      "GITHUB_APP_ID",
      "GITHUB_APP_INSTALLATION_ID",
      "GITHUB_APP_PRIVATE_KEY",
    ]) {
      expect(contextEnv).toContain(required);
      expect(corpusEnv).not.toContain(required);
    }
  });

  it("keeps the webhook gateway available and isolates gateway, home, and reports credentials", async () => {
    const yaml = await synthesizeApp();
    const deployments = parseDeployments(yaml);
    const gateway = requireDeployment(deployments, "temporal-temporal-gateway");
    const home = requireDeployment(
      deployments,
      "temporal-temporal-home-worker",
    );
    const reports = requireDeployment(
      deployments,
      "temporal-temporal-reports-worker",
    );
    const definitions = [
      {
        deployment: gateway,
        component: "gateway",
        strategy: {
          type: "RollingUpdate",
          rollingUpdate: { maxSurge: 1, maxUnavailable: 0 },
        },
        serviceAccountName: "temporal-gateway",
        resources: { requests: { cpu: "100m", memory: "256Mi" } },
      },
      {
        deployment: home,
        component: "home-worker",
        strategy: { type: "Recreate" },
        serviceAccountName: "temporal-home-worker",
        resources: { requests: { cpu: "100m", memory: "288Mi" } },
      },
      {
        deployment: reports,
        component: "reports-worker",
        strategy: {
          type: "RollingUpdate",
          rollingUpdate: { maxSurge: 1, maxUnavailable: 0 },
        },
        serviceAccountName: "temporal-reports-worker",
        resources: { requests: { cpu: "100m", memory: "352Mi" } },
      },
    ];
    for (const definition of definitions) {
      expect(definition.deployment.spec.replicas).toBe(1);
      expect(definition.deployment.spec.strategy).toEqual(definition.strategy);
      expect(definition.deployment.spec.template.spec).toMatchObject({
        automountServiceAccountToken: false,
        serviceAccountName: definition.serviceAccountName,
      });
      expect(
        definition.deployment.spec.template.metadata.labels["component"],
      ).toBe(definition.component);
      expect(
        definition.deployment.spec.template.spec.containers[0]?.resources,
      ).toEqual(definition.resources);
    }

    const webhook = requireResource(
      parseResources(yaml),
      "Service",
      "temporal-worker-gh-webhook",
    );
    expect(webhook.spec).toMatchObject({
      selector: { component: "gateway" },
      ports: [{ port: 9466, targetPort: 9466 }],
    });

    const gatewayEnv = envNames(gateway);
    const homeEnv = envNames(home);
    const reportsEnv = envNames(reports);
    for (const required of [
      "GITHUB_WEBHOOK_SECRET",
      "AGENT_TASK_API_TOKEN",
      "SLEEP_WEBHOOK_TOKEN",
      "XCODE_CLOUD_WEBHOOK_TOKEN",
      "SPECTRUM_PROJECT_ID",
      "SPECTRUM_PROJECT_SECRET",
      "SPECTRUM_WEBHOOK_SECRET",
    ]) {
      expect(gatewayEnv).toContain(required);
      expect(homeEnv).not.toContain(required);
      expect(reportsEnv).not.toContain(required);
    }
    expect(gatewayEnv).not.toContain("BLUEBUBBLES_URL");
    expect(gatewayEnv).not.toContain("BLUEBUBBLES_PASSWORD");
    expect(gatewayEnv).not.toContain("AGENT_CHAT_DISCORD_TOKEN");
    expect(gateway.metadata.annotations).toMatchObject({
      "operator.1password.io/auto-restart": "true",
    });
    for (const required of ["HA_URL", "HA_TOKEN"]) {
      expect(homeEnv).toContain(required);
      expect(gatewayEnv).not.toContain(required);
      expect(reportsEnv).not.toContain(required);
    }
    for (const required of [
      "AWS_ACCESS_KEY_ID",
      "AWS_SECRET_ACCESS_KEY",
      "MAIL_API_URL",
      "MAIL_API_TOKEN",
      "OPS_DASHBOARD_URL",
      "OPS_INGEST_TOKEN",
    ]) {
      expect(reportsEnv).toContain(required);
      expect(gatewayEnv).not.toContain(required);
      expect(homeEnv).not.toContain(required);
    }
    for (const routing of ["RECIPIENT_EMAIL", "SENDER_EMAIL"]) {
      expect(reportsEnv).not.toContain(routing);
      expect(gatewayEnv).not.toContain(routing);
      expect(homeEnv).not.toContain(routing);
    }
  });
});

describe("Temporal operations worker isolation", () => {
  it("isolates infra, repo, and Scout identities, resources, and credentials", async () => {
    const deployments = parseDeployments(await synthesizeApp());
    const infra = requireDeployment(
      deployments,
      "temporal-temporal-infra-worker",
    );
    const repo = requireDeployment(
      deployments,
      "temporal-temporal-repo-worker",
    );
    const scout = requireDeployment(
      deployments,
      "temporal-temporal-scout-worker",
    );

    expect(infra.spec.template.spec).toMatchObject({
      automountServiceAccountToken: true,
      serviceAccountName: "temporal-infra-worker",
    });
    expect(repo.spec.template.spec).toMatchObject({
      automountServiceAccountToken: false,
      serviceAccountName: "temporal-repo-worker",
    });
    expect(scout.spec.template.spec).toMatchObject({
      automountServiceAccountToken: false,
      serviceAccountName: "temporal-scout-worker",
    });
    expect(infra.spec.template.spec.containers[0]?.resources).toEqual({
      limits: { cpu: "1500m", memory: "6144Mi" },
      requests: { cpu: "500m", memory: "2176Mi" },
    });
    expect(repo.spec.template.spec.containers[0]?.resources).toEqual({
      limits: { cpu: "1500m", memory: "6144Mi" },
      requests: { cpu: "250m", memory: "288Mi" },
    });
    expect(scout.spec.template.spec.containers[0]?.resources).toEqual({
      limits: { cpu: "1500m", memory: "6144Mi" },
      requests: { cpu: "250m", memory: "512Mi" },
    });

    const infraEnv = envNames(infra);
    const repoEnv = envNames(repo);
    const scoutEnv = envNames(scout);
    for (const required of [
      "TALOSCONFIG",
      "GRAFANA_API_KEY",
      "ARGOCD_AUTH_TOKEN",
    ]) {
      expect(infraEnv).toContain(required);
      expect(repoEnv).not.toContain(required);
      expect(scoutEnv).not.toContain(required);
    }
    expect(repoEnv).toContain("FEEDS_URL");
    expect(repoEnv).toContain("FEEDS_MACHINE_TOKEN");
    expect(repoEnv).not.toContain("FRESHRSS_API_PASSWORD_FILE");
    expect(repoEnv).toContain("WOODPECKER_TOKEN");
    expect(repoEnv).toContain("LLM_GATEWAY_API_KEY");
    expect(repoEnv).not.toContain("OPENAI_API_KEY");
    expect(repoEnv).toContain("GITHUB_REVIEW_TOKEN");
    expect(scoutEnv).toContain("LLM_GATEWAY_API_KEY");
    expect(scoutEnv).not.toContain("OPENAI_API_KEY");

    const reviewToken = repo.spec.template.spec.containers[0]?.env.find(
      (entry) => entry.name === "GITHUB_REVIEW_TOKEN",
    );
    expect(reviewToken?.valueFrom?.secretKeyRef).toEqual({
      name: "temporal-ci-github-credentials",
      key: "GITHUB_REVIEW_TOKEN",
    });
    expect(repo.metadata.annotations).toMatchObject({
      "operator.1password.io/auto-restart": "true",
    });

    const resources = parseResources(await synthesizeApp());
    const ciGithubItem = resources.find(
      (resource) =>
        resource.kind === "OnePasswordItem" &&
        resource.metadata?.name === "temporal-ci-github-credentials",
    );
    expect(ciGithubItem?.metadata?.namespace).toBe("temporal");
    expect(ciGithubItem?.spec?.itemPath).toMatch(
      /\/items\/34gzcrhwdm34lpadyly3rcsu44$/u,
    );

    for (const nonReviewWorker of [
      infra,
      scout,
      requireDeployment(deployments, "temporal-temporal-billing-worker"),
      requireDeployment(deployments, "temporal-temporal-gateway"),
      requireDeployment(deployments, "temporal-temporal-workflows-candidate"),
    ]) {
      expect(envNames(nonReviewWorker)).not.toContain("GITHUB_REVIEW_TOKEN");
    }

    for (const retiredControl of [
      "SCOUT_BRYAN_BUCKS_CONTROL_URL",
      "SCOUT_BRYAN_BUCKS_CONTROL_TOKEN",
    ]) {
      expect(scoutEnv).not.toContain(retiredControl);
      expect(repoEnv).not.toContain(retiredControl);
      expect(infraEnv).not.toContain(retiredControl);
    }
  });

  it("enables Temporal worker observability dynamic config with v1.29 key casing", async () => {
    const resources = parseResources(await synthesizeApp());
    const dynamicConfig = resources.find(
      (resource) =>
        resource.kind === "ConfigMap" &&
        resource.metadata?.name === "temporal-dynamic-config",
    );

    expect(dynamicConfig).toBeDefined();
    const configYaml = dynamicConfig?.data?.["dynamic-config.yaml"] ?? "";
    expect(configYaml).toContain("frontend.WorkerHeartbeatsEnabled:");
    expect(configYaml).toContain("frontend.ListWorkersEnabled:");
    expect(configYaml).toContain("  - value: true");
    expect(configYaml).not.toContain("frontend.workerHeartbeatsEnabled:");
  });
});

describe("temporal homelab audit tooling access boundaries", () => {
  it("keeps the audit ClusterRole read-only and includes Tailscale CRDs", async () => {
    const resources = parseResources(await synthesizeApp());
    const auditRole = resources.find(
      (resource) =>
        resource.kind === "ClusterRole" &&
        resource.metadata?.name === "temporal-worker-audit-reader",
    );

    expect(auditRole).toBeDefined();
    const rules = auditRole?.rules ?? [];
    for (const rule of rules) {
      expect(rule.verbs ?? []).toEqual(["get", "list", "watch"]);
      expect(rule.resources ?? []).not.toContain("pods/exec");
    }
    expect(rules).toContainEqual({
      apiGroups: ["tailscale.com"],
      resources: ["connectors", "proxygroups", "proxyclasses"],
      verbs: ["get", "list", "watch"],
    });
    expect(rules).toContainEqual({
      apiGroups: ["velero.io"],
      resources: ["backups", "schedules", "backupstoragelocations", "restores"],
      verbs: ["get", "list", "watch"],
    });
  });

  it("keeps the agent worker out of every pod-exec RoleBinding", async () => {
    const resources = parseResources(await synthesizeApp());
    const execRoleNames = new Set(
      resources
        .filter(
          (resource) =>
            resource.kind === "Role" &&
            (resource.rules ?? []).some((rule) =>
              (rule.resources ?? []).includes("pods/exec"),
            ),
        )
        .flatMap((resource) =>
          resource.metadata?.name === undefined ? [] : [resource.metadata.name],
        ),
    );
    const execBindings = resources.filter(
      (resource) =>
        resource.kind === "RoleBinding" &&
        resource.roleRef?.kind === "Role" &&
        execRoleNames.has(resource.roleRef.name),
    );

    expect(execBindings.length).toBeGreaterThan(0);
    for (const binding of execBindings) {
      expect(
        binding.subjects?.map((subject) => subject.name) ?? [],
      ).not.toContain("temporal-agent-worker");
    }

    const auditBinding = resources.find(
      (resource) =>
        resource.kind === "ClusterRoleBinding" &&
        resource.metadata?.name === "temporal-worker-audit-reader",
    );
    expect(auditBinding?.subjects?.map((subject) => subject.name)).toEqual([
      "temporal-infra-worker",
      "temporal-agent-worker",
    ]);
  });

  it("gives the agent worker chat storage, provider auth, and read-only evidence configuration", async () => {
    const deployments = parseDeployments(await synthesizeApp());
    const agent = requireDeployment(
      deployments,
      "temporal-temporal-agent-worker",
    );
    const names = envNames(agent);

    for (const required of [
      "TEMPORAL_ADDRESS",
      "TEMPORAL_WORKER_ROLE",
      "CLAUDE_CODE_OAUTH_TOKEN",
      "CODEX_AUTH_JSON_B64",
      "S3_ENDPOINT",
      "AWS_ACCESS_KEY_ID",
      "AWS_SECRET_ACCESS_KEY",
      "LLM_GATEWAY_API_KEY",
      "PROMETHEUS_URL",
      "ALERT_DASHBOARD_URL",
    ]) {
      expect(names).toContain(required);
    }

    for (const prohibited of [
      "AGENT_TASK_API_TOKEN",
      "AGENT_CHAT_DISCORD_TOKEN",
      "ARGOCD_AUTH_TOKEN",
      "BUGSINK_TOKEN",
      "WOODPECKER_TOKEN",
      "CLOUDFLARE_API_TOKEN",
      "CODEX_API_KEY",
      "GITHUB_APP_ID",
      "GITHUB_APP_INSTALLATION_ID",
      "GITHUB_APP_PRIVATE_KEY",
      "GITHUB_REVIEW_TOKEN",
      "GITHUB_WEBHOOK_SECRET",
      "GRAFANA_API_KEY",
      "HA_TOKEN",
      "MAIL_API_TOKEN",
      "RECIPIENT_EMAIL",
      "SENDER_EMAIL",
      "XCODE_CLOUD_WEBHOOK_TOKEN",
    ]) {
      expect(names).not.toContain(prohibited);
    }
  });

  it("gives the infra worker the Grafana credentials and gcx configuration the audit needs", async () => {
    const deployments = parseDeployments(await synthesizeApp());
    const infra = requireDeployment(
      deployments,
      "temporal-temporal-infra-worker",
    );
    const names = envNames(infra);

    // `toolkit prom|grafana|loki|tempo` forwards canonical GRAFANA_URL and
    // GRAFANA_API_KEY to gcx's stateless runtime env overrides, so no gcx
    // context or GCX_CONFIG file is written on the pod.
    for (const required of [
      "GRAFANA_URL",
      "GRAFANA_API_KEY",
      "GCX_NO_UPDATE_NOTIFIER",
      "GCX_TELEMETRY",
    ]) {
      expect(names).toContain(required);
    }
    expect(names).not.toContain("GCX_CONFIG");

    // The agent worker is deliberately denied the same credentials.
    const agent = requireDeployment(
      deployments,
      "temporal-temporal-agent-worker",
    );
    const agentNames = envNames(agent);
    for (const prohibited of ["GRAFANA_API_KEY", "GCX_CONFIG"]) {
      expect(agentNames).not.toContain(prohibited);
    }
  });
});
