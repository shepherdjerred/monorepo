import { describe, expect, test } from "vitest";
import { App } from "cdk8s";
import { parseAllDocuments } from "yaml";
import { z } from "zod";
import {
  TEMPORAL_CHILD_SYNC_TIMEOUT_SECONDS,
  TEMPORAL_SCHEMA_MIGRATION_ACTIVE_DEADLINE_SECONDS,
} from "@shepherdjerred/homelab/cdk8s/src/temporal-release-budgets.ts";
import { PROMOTION_POD_TERMINATION_SECONDS } from "@shepherdjerred/ops-model/promotion/drain-policy.ts";
import { createTemporalChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/platform/temporal.ts";
import { createTemporalWorkersChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/platform/temporal-workers.ts";
import { createTemporalDataChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/platform/temporal-data.ts";
import { transitionRendering } from "@shepherdjerred/homelab/cdk8s/src/release-configuration.ts";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";

const ResourceSchema = z
  .object({
    kind: z.string(),
    metadata: z
      .object({
        name: z.string(),
        namespace: z.string().optional(),
        annotations: z.record(z.string(), z.string()).optional(),
      })
      .loose(),
    spec: z.unknown().optional(),
  })
  .loose();

function synthesize(outdir: string, create: (app: App) => unknown) {
  const app = new App({ outdir });
  create(app);
  return parseAllDocuments(app.synthYaml()).flatMap((document) => {
    const parsed = ResourceSchema.safeParse(document.toJSON());
    return parsed.success ? [parsed.data] : [];
  });
}

function resources() {
  return synthesize(".test-synth-temporal-server-lifecycle", (app) => {
    createTemporalChart(app);
    createTemporalWorkersChart(app);
  });
}

/**
 * The chart that renders the database, its TLS chain and its ingress policy:
 * the `temporal` chart itself until transition rendering moves them to the
 * operator-run `temporal-data` chart, released ahead of it.
 */
function databaseResources() {
  return transitionRendering()
    ? synthesize(
        ".test-synth-temporal-server-lifecycle-data",
        createTemporalDataChart,
      )
    : resources();
}

function findIn(
  synthesized: ReturnType<typeof resources>,
  kind: string,
  name: string,
) {
  const resource = synthesized.find(
    (candidate) => candidate.kind === kind && candidate.metadata.name === name,
  );
  if (resource === undefined) {
    throw new Error(`Missing ${kind}/${name}`);
  }
  return resource;
}

function findResource(kind: string, name: string) {
  return findIn(resources(), kind, name);
}

const ContainerSchema = z.object({
  name: z.string(),
  image: z.string(),
  args: z.array(z.string()).optional(),
  env: z
    .array(
      z
        .object({
          name: z.string(),
          value: z.string().optional(),
        })
        .loose(),
    )
    .optional(),
  securityContext: z.object({ readOnlyRootFilesystem: z.boolean() }).loose(),
  volumeMounts: z
    .array(z.object({ name: z.string(), mountPath: z.string() }).loose())
    .optional(),
});

const PodSpecSchema = z.object({
  containers: z.array(ContainerSchema),
  initContainers: z.array(ContainerSchema).optional(),
});

// Every synthesized Job/Deployment here has exactly one container; find it
// and fail with a resource-specific message if the shape ever changes.
function firstContainer(resourceSpec: unknown, description: string) {
  const spec = z
    .object({ template: z.object({ spec: PodSpecSchema }) })
    .parse(resourceSpec);
  const container = spec.template.spec.containers[0];
  if (container === undefined) {
    throw new Error(`${description} container was not synthesized`);
  }
  return container;
}

describe("Temporal server lifecycle", () => {
  test("cleans up successful namespace init and replaces failed attempts on retry", () => {
    const job = findResource("Job", "temporal-namespace-init");

    expect(
      job.metadata.annotations?.["argocd.argoproj.io/hook-delete-policy"],
    ).toBe("BeforeHookCreation,HookSucceeded");
  });

  test("migrates both schemas in a blocking Sync hook", () => {
    const job = findResource("Job", "temporal-schema-migration");
    // Sync, not PreSync: PreSync completes as its own phase before any
    // ordinary resource is applied, and this job mounts a secret cert-manager
    // only issues from a Certificate in the Sync phase. See the phase-ordering
    // test below, which is the guard that this cannot regress.
    expect(job.metadata.annotations).toMatchObject({
      "argocd.argoproj.io/hook": "Sync",
      "argocd.argoproj.io/hook-delete-policy":
        "BeforeHookCreation,HookSucceeded",
    });

    const container = firstContainer(job.spec, "Schema migration");
    const command = container.args?.join("\n") ?? "";

    expect(container.image).toBe(
      `temporalio/admin-tools:${versions["temporalio/admin-tools"]}`,
    );
    // The hook migrates the schema the server release expects, so both pins
    // must name the same Temporal release.
    expect(versions["temporalio/admin-tools"].split("@")[0]).toBe(
      versions["temporalio/server"].split("@")[0],
    );
    expect(command).toContain(
      "update-schema -d /etc/temporal/schema/postgresql/v12/temporal/versioned",
    );
    expect(command).toContain(
      "update-schema -d /etc/temporal/schema/postgresql/v12/visibility/versioned",
    );
    expect(command).toContain("--tls-server-name");
    expect(command).not.toContain("disable-host-verification");
    expect(container.securityContext.readOnlyRootFilesystem).toBe(true);

    // Must trust the stable CA (ca.crt), not the rotating leaf's own
    // certificate (tls.crt) — trusting the leaf would work until its next
    // cert-manager renewal, then silently fail.
    const caFileEnv = container.env?.find(
      (entry) => entry.name === "POSTGRES_TLS_CA_FILE",
    );
    expect(caFileEnv?.value).toBe("/etc/temporal/postgres-tls/ca.crt");
  });

  // The invariant nothing asserted, and which a PreSync migration violated:
  // ArgoCD runs PreSync as a whole phase before the Sync phase applies any
  // ordinary resource, so a hook may only depend on ordinary resources that
  // share its phase and sort earlier by wave. The migration mounts
  // `temporal-postgresql-tls`, talks to the database, and is covered by its own
  // egress policy — all three are ordinary Sync-phase resources.
  test("orders the schema migration after everything it needs and before the server", () => {
    const phase = (kind: string, name: string) =>
      findResource(kind, name).metadata.annotations?.[
        "argocd.argoproj.io/hook"
      ] ?? "Sync";
    const wave = (kind: string, name: string) =>
      Number(
        findResource(kind, name).metadata.annotations?.[
          "argocd.argoproj.io/sync-wave"
        ] ?? "0",
      );

    const migrationWave = wave("Job", "temporal-schema-migration");
    expect(phase("Job", "temporal-schema-migration")).toBe("Sync");

    // Each prerequisite in this chart is an ordinary Sync-phase resource, so
    // it must both share the phase and sort strictly earlier. Under
    // transition rendering the Certificate and the cluster belong to the
    // earlier `temporal-data` release and must not render here.
    const database = [
      ["Certificate", "temporal-postgresql"],
      ["postgresql", "temporal-postgresql"],
    ] as const;
    for (const [kind, name] of [
      ...(transitionRendering() ? [] : database),
      ["NetworkPolicy", "temporal-schema-migration-netpol"],
    ] as const) {
      expect(phase(kind, name)).toBe("Sync");
      expect(wave(kind, name)).toBeLessThan(migrationWave);
    }
    if (transitionRendering())
      for (const [kind, name] of database)
        expect(() => findResource(kind, name)).toThrow(`Missing ${kind}`);

    // The secret the migration mounts is the one that Certificate issues.
    const certificate = z
      .object({ spec: z.object({ secretName: z.string() }).loose() })
      .parse(findIn(databaseResources(), "Certificate", "temporal-postgresql"));
    expect(certificate.spec.secretName).toBe("temporal-postgresql-tls");
    expect(
      JSON.stringify(findResource("Job", "temporal-schema-migration")),
    ).toContain("temporal-postgresql-tls");

    // And the server must not boot against an unmigrated schema.
    expect(phase("Deployment", "temporal-temporal-server")).toBe("Sync");
    expect(migrationWave).toBeLessThan(
      wave("Deployment", "temporal-temporal-server"),
    );
  });

  test("stages the PostgreSQL ingress netpol ahead of the schema migration Job", () => {
    const netpol = findIn(
      databaseResources(),
      "NetworkPolicy",
      "temporal-postgresql-netpol",
    );
    expect(netpol.metadata.annotations).toMatchObject({
      "argocd.argoproj.io/hook": "PreSync",
      "argocd.argoproj.io/sync-wave": "-3",
    });

    // The netpol is a PreSync hook and the migration a Sync hook, so the whole
    // PreSync phase — not a wave comparison — is what orders them.
    const schemaJob = findResource("Job", "temporal-schema-migration");
    expect(schemaJob.metadata.annotations?.["argocd.argoproj.io/hook"]).toBe(
      "Sync",
    );

    const serialized = JSON.stringify(netpol.spec);
    expect(serialized).toContain('"app":"temporal-server"');
    expect(serialized).toContain('"app":"temporal-schema-migration"');
  });

  test("starts the server without schema setup and verifies PostgreSQL identity", () => {
    const deployment = findResource("Deployment", "temporal-temporal-server");
    const container = firstContainer(deployment.spec, "Temporal server");

    expect(container.image).toBe(
      `temporalio/server:${versions["temporalio/server"]}`,
    );
    expect(container.args?.join(" ") ?? "").not.toContain("autosetup");
    expect(container.securityContext.readOnlyRootFilesystem).toBe(true);
    expect(container.volumeMounts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ mountPath: "/etc/temporal/postgres-tls" }),
        expect.objectContaining({ mountPath: "/etc/temporal/config" }),
      ]),
    );

    // The DB_*/POSTGRES_*/SQL_* variables that used to carry this
    // configuration were dockerize template inputs read by the auto-setup
    // image. temporalio/server renders no template and expands no
    // environment variables, so leaving them here would look like
    // configuration while configuring nothing. The credential in particular
    // must not be in this container: only the init container renders it.
    const env = new Map(
      (container.env ?? []).map((entry) => [entry.name, entry.value]),
    );
    for (const inert of [
      "DB",
      "POSTGRES_SEEDS",
      "POSTGRES_PWD",
      "SQL_TLS_ENABLED",
      "SQL_CA",
      "SQL_HOST_VERIFICATION",
      "NUM_HISTORY_SHARDS",
      "SERVICES",
    ]) {
      expect(env.has(inert)).toBe(false);
    }
  });

  test("limits the schema hook to DNS and PostgreSQL egress", () => {
    const policy = findResource(
      "NetworkPolicy",
      "temporal-schema-migration-netpol",
    );
    const serialized = JSON.stringify(policy.spec);

    expect(serialized).toContain('"app":"temporal-schema-migration"');
    expect(serialized).toContain('"port":53');
    expect(serialized).toContain('"port":5432');
    expect(serialized).not.toContain('"port":7233');
  });
});

describe("Temporal release budgets", () => {
  test("keeps the schema migration inside the release sync budget", () => {
    // The release waiter must outlast this hook. Raising the deadline without
    // raising the floor reintroduces the builds 16963/16977 failure, where CI
    // timed out a still-running migration and the next build replaced the
    // in-flight hook mid-DDL.
    expect(TEMPORAL_CHILD_SYNC_TIMEOUT_SECONDS).toBeGreaterThan(
      TEMPORAL_SCHEMA_MIGRATION_ACTIVE_DEADLINE_SECONDS,
    );
    const job = findResource("Job", "temporal-schema-migration");
    const spec = z
      .object({ activeDeadlineSeconds: z.number() })
      .loose()
      .parse(job.spec);
    expect(spec.activeDeadlineSeconds).toBe(
      TEMPORAL_SCHEMA_MIGRATION_ACTIVE_DEADLINE_SECONDS,
    );
  });

  test("sizes promotion-worker progressDeadlineSeconds and child sync timeout above its Recreate drain grace", () => {
    const promotion = findResource(
      "Deployment",
      "temporal-temporal-promotion-worker",
    );
    const spec = z
      .object({
        progressDeadlineSeconds: z.number(),
        template: z.object({
          spec: z.object({ terminationGracePeriodSeconds: z.number() }).loose(),
        }),
      })
      .loose()
      .parse(promotion.spec);
    expect(spec.template.spec.terminationGracePeriodSeconds).toBe(
      PROMOTION_POD_TERMINATION_SECONDS,
    );
    expect(spec.progressDeadlineSeconds).toBe(
      PROMOTION_POD_TERMINATION_SECONDS + 300,
    );
    expect(spec.progressDeadlineSeconds).toBeGreaterThan(
      PROMOTION_POD_TERMINATION_SECONDS,
    );
    expect(TEMPORAL_CHILD_SYNC_TIMEOUT_SECONDS).toBeGreaterThan(
      spec.progressDeadlineSeconds,
    );
  });

  test("preserves temporal chart cdk8s.io/metadata.addr selectors across the temporal-workers split", () => {
    const workerResources = synthesize(
      ".test-synth-temporal-workers-selectors",
      createTemporalWorkersChart,
    );
    const deployments = workerResources.filter(
      (resource) => resource.kind === "Deployment",
    );
    expect(deployments.length).toBe(14);
    const selectors = new Map<string, string>();
    for (const deployment of deployments) {
      const spec = z
        .object({
          selector: z.object({
            matchLabels: z.record(z.string(), z.string()),
          }),
          template: z.object({
            metadata: z.object({
              labels: z.record(z.string(), z.string()),
            }),
          }),
        })
        .loose()
        .parse(deployment.spec);
      const addr = spec.selector.matchLabels["cdk8s.io/metadata.addr"];
      expect(addr).toMatch(/^temporal-temporal-/u);
      expect(spec.template.metadata.labels["cdk8s.io/metadata.addr"]).toBe(
        addr,
      );
      selectors.set(deployment.metadata.name, addr ?? "");
    }
    expect(selectors.get("temporal-temporal-workflows-candidate")).toBe(
      "temporal-temporal-workflows-candidate-c8146d76",
    );
    expect(selectors.get("temporal-temporal-agent-worker")).toBe(
      "temporal-temporal-agent-worker-c8de444e",
    );
    expect(selectors.get("temporal-temporal-streambot-worker")).toBe(
      "temporal-temporal-streambot-worker-c86f4f27",
    );
    expect(selectors.get("temporal-temporal-renovate-proposal-worker")).toBe(
      "temporal-temporal-renovate-proposal-worker-c8c03889",
    );
  });
});
