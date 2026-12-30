import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { setTimeout as delay } from "node:timers/promises";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  readFile,
  rm,
  mkdir,
  writeFile,
  stat,
  readdir,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DeliveryClientError } from "@shepherdjerred/delivery/client";
import { ArtifactVersionSchema } from "@shepherdjerred/delivery/contract";
import type { ArtifactVersion } from "@shepherdjerred/delivery/contract";
import {
  publicationOwners,
  type PublicationOwners,
} from "@shepherdjerred/ops-model/delivery-catalog/publication-owners.ts";
import {
  ChartPublicationSchema,
  type ChartPublication,
} from "@shepherdjerred/ops-model/chart-publication.ts";
import { workerPoolTemplate } from "#cdk8s/scripts/delivery/worker-pool-template.ts";
import {
  CHARTMUSEUM_API,
  fetchChartMuseumRelease,
} from "./helm-chartmuseum-inventory.ts";
import {
  PLANNING_BASE_CONCURRENCY,
  planningBases,
  retainCurrentProducerArchives,
  retainDeliveryChartBases,
  validateChartProducerVersion,
  chartValidationValues,
  bindChartImageDependencies,
  stagedChartFingerprint,
  type ChartPlanningBase,
  type ChartPlanningClient,
} from "./helm-delivery-publication.ts";
import {
  fingerprintChart,
  planCharts,
  type ChartInput,
} from "./helm-release-core.ts";
import { runCommand, stageChart } from "./helm-push.ts";
import {
  ensureOciBootstrapChart,
  isRetainableChartOrigin,
} from "./helm-oci-bootstrap.ts";
import { validateHelmTemplate } from "./helm-template-validation.ts";
import { z } from "zod";

const parameter = (field: string, name: string) =>
  `{{ required \`Delivery requires image:${name}\` (get (get (.Values.delivery | default dict) "${field}" | default dict) "${name}") }}`;

const version = "2.0.0-1000042";
const digest = `sha256:${"a".repeat(64)}`;

describe("ChartMuseum inventory read", () => {
  const chartName = "alloy-gateway-companion";
  const chartDigest = digest.slice("sha256:".length);
  const archiveUrl = `charts/${chartName}-${version}.tgz`;
  const reset = new Error("fetch failed", {
    cause: Object.assign(new Error("connection closed"), {
      code: "ECONNRESET",
    }),
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test.each([502, 503, 504])(
    "retries HTTP %i and reads the release",
    async (status) => {
      const fetch = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(new Response("gateway unavailable", { status }))
        .mockResolvedValueOnce(
          Response.json([{ version, urls: [archiveUrl], digest: chartDigest }]),
        );
      const sleep = vi.spyOn(Bun, "sleep").mockResolvedValue(undefined);

      await expect(fetchChartMuseumRelease(chartName)).resolves.toEqual({
        version,
        url: archiveUrl,
        digest: chartDigest,
      });
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(fetch).toHaveBeenLastCalledWith(
        `${CHARTMUSEUM_API}/${chartName}`,
        {
          signal: expect.any(AbortSignal),
        },
      );
      expect(sleep.mock.calls).toEqual([[1000]]);
    },
  );

  test("retries transport failures before and after response headers", async () => {
    const interruptedBody = new ReadableStream({
      start(controller) {
        controller.error(reset);
      },
    });
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(reset)
      .mockResolvedValueOnce(new Response(interruptedBody))
      .mockResolvedValueOnce(Response.json([]));
    const sleep = vi.spyOn(Bun, "sleep").mockResolvedValue(undefined);

    await expect(fetchChartMuseumRelease(chartName)).resolves.toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls).toEqual([[1000], [2000]]);
  });

  test("retries a gateway error when canceling its failed response body rejects", async () => {
    const failedBody = new ReadableStream({
      start(controller) {
        controller.error(reset);
      },
    });
    const cancel = vi.spyOn(failedBody, "cancel");
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(failedBody, { status: 502 }))
      .mockResolvedValueOnce(Response.json([]));
    const sleep = vi.spyOn(Bun, "sleep").mockResolvedValue(undefined);

    await expect(fetchChartMuseumRelease(chartName)).resolves.toBeUndefined();
    expect(cancel).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(sleep.mock.calls).toEqual([[1000]]);
  });

  test("fails within the bounded retry budget when the gateway stays unavailable", async () => {
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(
        async () => new Response("gateway unavailable", { status: 502 }),
      );
    const sleep = vi.spyOn(Bun, "sleep").mockResolvedValue(undefined);

    await expect(fetchChartMuseumRelease(chartName)).rejects.toThrow(
      `ChartMuseum inventory failed for ${chartName}: HTTP 502`,
    );
    expect(fetch).toHaveBeenCalledTimes(7);
    expect(sleep.mock.calls).toEqual([
      [1000],
      [2000],
      [4000],
      [8000],
      [16_000],
      [32_000],
    ]);
  });

  test("stops on a missing chart even after a retry", async () => {
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(null, { status: 502 }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    const sleep = vi.spyOn(Bun, "sleep").mockResolvedValue(undefined);

    await expect(fetchChartMuseumRelease(chartName)).resolves.toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(sleep.mock.calls).toEqual([[1000]]);
  });

  test.each([403, 500])("fails immediately on HTTP %i", async (status) => {
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(null, { status }));

    await expect(fetchChartMuseumRelease(chartName)).rejects.toThrow(
      `ChartMuseum inventory failed for ${chartName}: HTTP ${status.toString()}`,
    );
    expect(fetch).toHaveBeenCalledOnce();
  });

  test("fails immediately on an unrecognized fetch error", async () => {
    const error = new TypeError("Unexpected request option");
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(error);

    await expect(fetchChartMuseumRelease(chartName)).rejects.toBe(error);
    expect(fetch).toHaveBeenCalledOnce();
  });

  test("fails immediately on malformed inventory JSON", async () => {
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("Bad Gateway"));

    await expect(fetchChartMuseumRelease(chartName)).rejects.toBeInstanceOf(
      SyntaxError,
    );
    expect(fetch).toHaveBeenCalledOnce();
  });

  test("fails immediately on an invalid inventory entry", async () => {
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json([{ version }]));

    await expect(fetchChartMuseumRelease(chartName)).rejects.toBeInstanceOf(
      z.ZodError,
    );
    expect(fetch).toHaveBeenCalledOnce();
  });
});

async function validationChart(
  root: string,
  template: string,
): Promise<string> {
  const chart = path.join(root, "chart");
  await mkdir(path.join(chart, "templates"), { recursive: true });
  await writeFile(
    path.join(chart, "Chart.yaml"),
    "apiVersion: v2\nname: validation\nversion: 1.0.0\n",
  );
  await writeFile(path.join(chart, "templates", "fixture.yaml"), template);
  return chart;
}

test("successful real Helm validation discards complete render output outside the packaged chart", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "helm-private-validation-"));
  try {
    const chart = await validationChart(
      root,
      'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: example\ndata:\n  payload: {{ repeat 65536 "x" | quote }}\n',
    );
    await validateHelmTemplate(chart, [], root);
    expect(await readdir(root)).toEqual(["chart"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("failed real Helm validation retains bounded private diagnostics without echoing rendered values", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "helm-private-failure-"));
  try {
    const chart = await validationChart(
      root,
      '{{ fail (repeat 65537 "x") }}\n',
    );
    const failure: unknown = await validateHelmTemplate(chart, [], root).catch(
      (error: unknown) => error,
    );
    expect(String(failure)).toContain("output limit exceeded: true");
    const { cause } = z
      .object({
        cause: z.object({ outputPath: z.string(), diagnosticPath: z.string() }),
      })
      .parse(failure);
    const diagnosticStat = await stat(cause.diagnosticPath);
    const outputStat = await stat(cause.outputPath);
    const directoryStat = await stat(path.dirname(cause.outputPath));
    expect(diagnosticStat.size).toBe(65_536);
    expect(diagnosticStat.mode & 0o777).toBe(0o600);
    expect(outputStat.mode & 0o777).toBe(0o600);
    expect(directoryStat.mode & 0o777).toBe(0o700);
    const diagnostic = await readFile(cause.diagnosticPath, "utf8");
    expect(diagnostic).toContain("execution error");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("real Helm failure still fails below the output bound and keeps its cause private", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "helm-private-required-"));
  try {
    const chart = await validationChart(
      root,
      '{{ required "synthetic owner image required" .Values.image }}\n',
    );
    const failure: unknown = await validateHelmTemplate(chart, [], root).catch(
      (error: unknown) => error,
    );
    expect(String(failure)).toContain("exit 1, output limit exceeded: false");
    expect(String(failure)).not.toContain("synthetic owner image required");
    const { cause } = z
      .object({ cause: z.object({ diagnosticPath: z.string() }) })
      .parse(failure);
    expect(await readFile(cause.diagnosticPath, "utf8")).toContain(
      "synthetic owner image required",
    );
    await rm(chart, { recursive: true });
    expect(await Bun.file(cause.diagnosticPath).exists()).toBe(true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the real synth child receives the parent's exact chart revision inventory", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "helm-child-inventory-"));
  const output = path.join(directory, "source.json");
  const key = "HOMELAB_CHART_REVISIONS_JSON";
  const previous = Bun.env[key];
  const previousVault = Bun.env["OP_SERVICE_ACCOUNT_TOKEN"];
  const code = `
    import { App, Chart } from "cdk8s";
    import { createSyncthingApp } from "./src/resources/argo-applications/media/syncthing.ts";
    import { applyApplicationReleasePolicy } from "./src/application-release-policy.ts";
    const app = new App();
    const chart = new Chart(app, "apps");
    createSyncthingApp(chart);
    applyApplicationReleasePolicy(app);
    await Bun.write(${JSON.stringify(output)}, JSON.stringify({
      ...chart.toJson()[0].spec.source,
      vaultCredentialPresent: Bun.env.OP_SERVICE_ACCOUNT_TOKEN !== undefined,
    }));
  `;
  try {
    Bun.env["OP_SERVICE_ACCOUNT_TOKEN"] = "test-only-vault";
    Reflect.deleteProperty(Bun.env, key);
    await runCommand([process.execPath, "-e", code], {
      cwd: new URL("../../src/cdk8s/", import.meta.url).pathname,
    });
    expect(JSON.parse(await readFile(output, "utf8"))).toMatchObject({
      targetRevision: "~2.0.0-0",
      vaultCredentialPresent: false,
    });
    Bun.env[key] = JSON.stringify({ syncthing: version });
    await runCommand([process.execPath, "-e", code], {
      cwd: new URL("../../src/cdk8s/", import.meta.url).pathname,
    });
    expect(JSON.parse(await readFile(output, "utf8"))).toMatchObject({
      targetRevision: version,
      vaultCredentialPresent: false,
    });
  } finally {
    if (previous === undefined) Reflect.deleteProperty(Bun.env, key);
    else Bun.env[key] = previous;
    if (previousVault === undefined) delete Bun.env["OP_SERVICE_ACCOUNT_TOKEN"];
    else Bun.env["OP_SERVICE_ACCOUNT_TOKEN"] = previousVault;
    await rm(directory, { recursive: true, force: true });
  }
});

test("producer validation supplies required selections outside packaged chart defaults", () => {
  for (const name of ["storm-forum", "storm-forum-beta"])
    expect(chartValidationValues(name)).toMatchObject({
      delivery: {
        bundleSha256: "f".repeat(64),
        previousBundleSha256: "e".repeat(64),
      },
    });
  expect(chartValidationValues("not-a-chart")).toBeUndefined();
  expect(chartValidationValues("delivery")).toMatchObject({
    delivery: {
      image: `docker.io/shepherdjerred/delivery@sha256:${"f".repeat(64)}`,
    },
  });
  expect(chartValidationValues("arcade")).toMatchObject({
    delivery: {
      images: {
        arcade: `docker.io/shepherdjerred/arcade@sha256:${"f".repeat(64)}`,
      },
    },
  });
  for (const name of ["temporal-workers", "scout-beta", "scout-prod"])
    expect(chartValidationValues(name)).toMatchObject({
      delivery: {
        workerPool: expect.stringContaining(
          '"schema":"delivery-worker-pool/v1"',
        ),
      },
    });
});

test("publication freezes only exact root dependencies and preserves required PG selections and YAML 1.1 strings", () => {
  const input = JSON.stringify({
    spec: {
      image: parameter("dependencies", "caddy-s3proxy"),
      runtime: parameter("images", "temporal-worker"),
      parameters: { dedup: "off", shared: "yes" },
    },
  });
  const image = `docker.io/shepherdjerred/caddy-s3proxy@${digest}`;
  const rendered = bindChartImageDependencies(input, {
    "shepherdjerred/caddy-s3proxy": digest,
  });
  expect(Bun.YAML.parse(rendered)).toEqual({
    spec: {
      image,
      runtime: parameter("images", "temporal-worker"),
      parameters: { dedup: "off", shared: "yes" },
    },
  });
  expect(() => bindChartImageDependencies(input, {})).toThrow(
    "original published image:caddy-s3proxy",
  );
  expect(() =>
    bindChartImageDependencies(input, {
      "shepherdjerred/caddy-s3proxy": "latest",
    }),
  ).toThrow("original published image");
});

describe("actual active Delivery archives", () => {
  const cdk = new URL("../../src/cdk8s/", import.meta.url).pathname;
  const selectedImage = `docker.io/shepherdjerred/delivery@sha256:${"b".repeat(64)}`;
  const synthTimeout = 30_000;
  let directory: string | undefined;

  beforeAll(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "delivery-chart-values-"));
    const synth = Bun.spawnSync(
      [
        "bun",
        "-e",
        `import { App } from "cdk8s";
        import { createDeliveryChart } from "./src/cdk8s-charts/platform/delivery.ts";
        import { createDeliveryControlPlaneChart } from "./src/cdk8s-charts/platform/delivery-control-plane.ts";
        import { applyOrdinaryDeliveryImageBindings } from "./src/ordinary-delivery-image-bindings.ts";
        import { deliveryActivation, deliveryExecutorActivation } from "./src/resources/delivery/activation.ts";
        import { prepareDockerHubPullSecrets, attachDockerHubPullSecrets } from "./src/dockerhub-pull-secrets.ts";
        import { applyApplicationReleasePolicy } from "./src/application-release-policy.ts";
        const app = new App({outdir: process.argv[1]});
        createDeliveryChart(app, deliveryActivation());
        createDeliveryControlPlaneChart(app, deliveryExecutorActivation());
        prepareDockerHubPullSecrets(app);
        applyOrdinaryDeliveryImageBindings(app);
        attachDockerHubPullSecrets(app);
        applyApplicationReleasePolicy(app);
        app.synth();`,
        directory,
      ],
      { cwd: cdk, timeout: synthTimeout, windowsHide: true },
    );
    if (synth.exitCode !== 0) {
      throw new Error(
        `Delivery synthesis failed (${String(synth.exitCode)}): ${synth.stderr.toString("utf8")}`,
      );
    }
  }, synthTimeout);

  afterAll(async () => {
    if (directory !== undefined) {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test.each([
    { name: "delivery", imageValueKey: "delivery.image", imageReferences: 2 },
    {
      name: "delivery-control-plane",
      imageValueKey: "delivery.images.delivery-control-plane",
      imageReferences: 3,
    },
  ])(
    "$name lints and renders without packaging validation selections",
    async ({ name, imageValueKey, imageReferences }) => {
      if (directory === undefined)
        throw new Error("Delivery synthesis did not run");
      const chartDirectory = path.join(cdk, "helm", name);
      const manifestPath = path.join(directory, `${name}.k8s.yaml`);
      const values = await readFile(path.join(chartDirectory, "values.yaml"));
      const stagingDirectory = path.join(directory, "staged", name);
      const archive = await stageChart(
        {
          name,
          chartDirectory,
          manifestPath,
          fingerprint: "native-validation",
        },
        "2.0.0-1",
        stagingDirectory,
      );
      // The planner compares discoverChartInputs' key; the published
      // fingerprint must be that same key or retention never matches.
      expect(await stagedChartFingerprint(name, stagingDirectory)).toBe(
        await fingerprintChart(
          chartDirectory,
          manifestPath,
          workerPoolTemplate(await readFile(manifestPath, "utf8"), name),
        ),
      );
      const valuesTar = Bun.spawnSync(
        ["tar", "-xOf", archive, `${name}/values.yaml`],
        { stdout: "pipe", stderr: "pipe", windowsHide: true },
      );
      expect(valuesTar.exitCode).toBe(0);
      expect(valuesTar.stdout).toEqual(values);
      const listTar = Bun.spawnSync(["tar", "-tzf", archive], {
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });
      expect(listTar.exitCode).toBe(0);
      expect(listTar.stdout.toString("utf8")).not.toContain("validation.json");
      const helmResult = Bun.spawnSync(
        [
          "helm",
          "template",
          "selected-image",
          archive,
          "--set-string",
          `${imageValueKey}=${selectedImage}`,
        ],
        { stdout: "pipe", stderr: "pipe", timeout: 30_000, windowsHide: true },
      );
      expect(helmResult.exitCode).toBe(0);
      const rendered = helmResult.stdout.toString("utf8");
      expect(rendered.split(selectedImage)).toHaveLength(imageReferences + 1);
      expect(await readFile(path.join(chartDirectory, "values.yaml"))).toEqual(
        values,
      );
    },
  );
});

const fingerprints = {
  arcade: `sha256:${"1".repeat(64)}`,
  apps: `sha256:${"2".repeat(64)}`,
  changed: `sha256:${"3".repeat(64)}`,
};
function fingerprintOf(name: string): string {
  const value = new Map(Object.entries(fingerprints)).get(name);
  if (value === undefined) throw new Error(`No fixture fingerprint ${name}`);
  return value;
}
const inputs: ChartInput[] = [
  {
    name: "arcade",
    fingerprint: fingerprints.arcade,
    chartDirectory: "/unused",
    manifestPath: "/unused",
  },
  {
    name: "apps",
    fingerprint: fingerprints.apps,
    chartDirectory: "/unused",
    manifestPath: "/unused",
  },
];
const qualifiedVersion = "2.0.0-1000030";
const older = new Map([
  ["arcade", { version: "2.0.0-1000041" }],
  ["apps", { version: "2.0.0-1000041" }],
]);

function unexpected(): never {
  throw new Error("Unexpected Delivery or ChartMuseum access");
}

function qualified(
  name: string,
  overrides: Record<string, unknown> = {},
): ArtifactVersion {
  return ArtifactVersionSchema.parse({
    id: `ci/1/30/chart/${name}`,
    buildId: `ci/1/30/${name}`,
    serviceId: publicationOwners().chart(name) ?? "gitops",
    component: `chart:${name}`,
    kind: "chart",
    uri: `https://charts.tailnet-1a49.ts.net/charts/${name}-${qualifiedVersion}.tgz`,
    digest,
    version: qualifiedVersion,
    sourceRevision: "b".repeat(40),
    createdAt: "2026-10-17T10:00:00.000Z",
    contentFingerprint:
      "contentFingerprint" in overrides
        ? overrides["contentFingerprint"]
        : fingerprintOf(name),
    ...overrides,
  });
}

function catalogClient(
  artifacts: Record<string, ArtifactVersion | (() => never)>,
): ChartPlanningClient & { readonly queries: unknown[] } {
  const queries: unknown[] = [];
  return {
    queries,
    latestRetainableArtifact: async (query) => {
      queries.push(query);
      const name = query.component.slice("chart:".length);
      const artifact = artifacts[name];
      if (artifact === undefined)
        throw new DeliveryClientError(404, "NOT_FOUND", `No ${name}`);
      return typeof artifact === "function" ? artifact() : artifact;
    },
  };
}

function receipt(): ChartPublication {
  return {
    schema: "delivery-chart-publications/v2",
    sourceRevision: "a".repeat(40),
    repositoryId: 1,
    pipelineNumber: 42,
    charts: [],
    retained: [],
  };
}

async function plan(options: Partial<Parameters<typeof planningBases>[1]>) {
  const bases = await planningBases(inputs, {
    version,
    dryRun: false,
    deliveryCatalog: true,
    inventory: older,
    archive: unexpected,
    pipelineNumber: 42,
    ...options,
  });
  return { bases, plan: planCharts(inputs, bases) };
}

test("an unchanged chart is retained against Delivery's qualified artifact instead of republished", async () => {
  const client = catalogClient({
    arcade: qualified("arcade"),
    apps: () => {
      throw new Error("apps has no Delivery owner");
    },
  });
  const { bases, plan: result } = await plan({ client });
  expect(result.publishOrder).toEqual(["apps"]);
  expect(client.queries).toEqual([
    {
      serviceId: "arcade",
      component: "chart:arcade",
      kind: "chart",
      beforePipeline: 42,
    },
  ]);
  const publication = receipt();
  await retainCurrentProducerArchives(publication, bases, result, version);
  retainDeliveryChartBases(publication, bases, result, version);
  expect(publication.charts).toEqual([]);
  expect(publication.retained).toEqual([
    {
      name: "arcade",
      revision: qualifiedVersion,
      digest,
      artifactId: "ci/1/30/chart/arcade",
      contentFingerprint: fingerprints.arcade,
    },
  ]);
  expect(ChartPublicationSchema.parse(publication)).toEqual(publication);
});

function pendingChart(name: string): ArtifactVersion {
  return qualified(name, {
    id: `ci/1/41/chart/${name}`,
    buildId: `ci/1/41/${name}`,
    version: "2.0.0-1000041",
  });
}

test("back-to-back pipelines retain the previous pipeline's pending charts before they qualify", async () => {
  // Pipeline 30 qualified older content; pipeline 41 published today's bytes
  // and is still pending when pipeline 42's chart step plans its release.
  const queries: unknown[] = [];
  const client: ChartPlanningClient = {
    latestRetainableArtifact: async (query) => {
      queries.push(query);
      const name = query.component.slice("chart:".length);
      return query.beforePipeline > 41
        ? pendingChart(name)
        : qualified(name, { contentFingerprint: fingerprints.changed });
    },
  };
  const { bases, plan: result } = await plan({ client });
  expect(result.publishOrder).toEqual(["apps"]);
  const publication = receipt();
  retainDeliveryChartBases(publication, bases, result, version);
  expect(publication.retained.map((entry) => entry.artifactId)).toEqual([
    "ci/1/41/chart/arcade",
  ]);
  expect(publication.retained.map((entry) => entry.revision)).toEqual([
    "2.0.0-1000041",
  ]);
  // Comparing against the stale qualified chart republished identical bytes.
  const stale = await plan({ client, pipelineNumber: 41 });
  expect(stale.plan.publishOrder).toEqual(["arcade", "apps"]);
  expect(queries).toHaveLength(2);
});

test("changed content publishes the leaf and forces the coordinating apps chart", async () => {
  const { bases, plan: result } = await plan({
    client: catalogClient({
      arcade: qualified("arcade", { contentFingerprint: fingerprints.changed }),
      apps: qualified("apps"),
    }),
  });
  expect(result.publishOrder).toEqual(["arcade", "apps"]);
  const publication = receipt();
  retainDeliveryChartBases(publication, bases, result, version);
  expect(publication.retained).toEqual([]);
});

test("a chart without a qualified base is published once; other Delivery failures stop the release", async () => {
  const { plan: result } = await plan({
    client: catalogClient({ apps: qualified("apps") }),
  });
  expect(result.publishOrder).toEqual(["arcade", "apps"]);
  await expect(
    plan({
      client: catalogClient({
        arcade: () => {
          throw new DeliveryClientError(503, "UNAVAILABLE", "down");
        },
        apps: qualified("apps"),
      }),
    }),
  ).rejects.toMatchObject({ status: 503 });
  await expect(plan({})).rejects.toThrow("requires a Delivery client");
});

test("a qualified chart registered before content fingerprints is republished once", async () => {
  const { plan: result } = await plan({
    client: catalogClient({
      arcade: qualified("arcade", { contentFingerprint: undefined }),
      apps: qualified("apps"),
    }),
  });
  expect(result.publishOrder).toEqual(["arcade", "apps"]);
});

test("a qualified chart under another owner or component is a broken contract", async () => {
  await expect(
    plan({
      client: catalogClient({
        arcade: qualified("arcade", { serviceId: "gitops" }),
        apps: qualified("apps"),
      }),
    }),
  ).rejects.toThrow("canonical owner");
  await expect(
    plan({
      client: catalogClient({
        arcade: qualified("arcade", { version: "5.2.0" }),
        apps: qualified("apps"),
      }),
    }),
  ).rejects.toThrow("CI revision");
});

test("a retry compares against this producer's own ChartMuseum archive and records it as published", async () => {
  const archive: ChartPlanningBase = {
    version,
    fingerprint: fingerprints.arcade,
    digest,
  };
  const trackerFingerprint = `sha256:${"9".repeat(64)}`;
  const retryInputs: ChartInput[] = [
    ...inputs,
    {
      name: "tracker",
      fingerprint: trackerFingerprint,
      chartDirectory: "/unused",
      manifestPath: "/unused",
    },
  ];
  const downloads: string[] = [];
  const client = catalogClient({
    arcade: unexpected,
    tracker: qualified("tracker", { contentFingerprint: trackerFingerprint }),
  });
  const bases = await planningBases(retryInputs, {
    version,
    dryRun: false,
    deliveryCatalog: true,
    inventory: new Map([
      ["arcade", { version }],
      ["tracker", { version: "2.0.0-1000041" }],
      ["apps", { version: "2.0.0-1000041" }],
    ]),
    archive: async (name) => {
      downloads.push(name);
      return archive;
    },
    client,
    pipelineNumber: 42,
  });
  const result = planCharts(retryInputs, bases);
  expect(downloads).toEqual(["arcade"]);
  expect(client.queries).toHaveLength(1);
  expect(result.publishOrder).toEqual(["apps"]);
  const publication = receipt();
  await retainCurrentProducerArchives(publication, bases, result, version);
  retainDeliveryChartBases(publication, bases, result, version);
  expect(publication.charts).toEqual([
    {
      name: "arcade",
      revision: version,
      digest,
      contentFingerprint: fingerprints.arcade,
    },
  ]);
  expect(publication.retained.map((chart) => chart.name)).toEqual(["tracker"]);
  expect(ChartPublicationSchema.parse(publication)).toEqual(publication);
  expect(() =>
    validateChartProducerVersion(publication, "1000042"),
  ).not.toThrow();
  expect(() => validateChartProducerVersion(publication, "1000043")).toThrow(
    "exact CI producer",
  );
});

test("a charts-bootstrap retry completes missing OCI publication and records the OCI manifest digest", async () => {
  const bootstrapFingerprint = `sha256:${"4".repeat(64)}`;
  const archiveBytes = new TextEncoder().encode("charts-bootstrap-tgz-bytes");
  const archiveDigest = `sha256:${createHash("sha256").update(archiveBytes).digest("hex")}`;
  const ociManifest = JSON.stringify({
    schemaVersion: 2,
    mediaType: "application/vnd.oci.image.manifest.v1+json",
    config: {
      mediaType: "application/vnd.cncf.helm.config.v1+json",
      digest: `sha256:${"5".repeat(64)}`,
      size: 2,
    },
    layers: [
      {
        mediaType: "application/vnd.cncf.helm.chart.content.v1.tar+gzip",
        digest: archiveDigest,
        size: archiveBytes.byteLength,
      },
    ],
  });
  const ociManifestDigest = `sha256:${createHash("sha256").update(ociManifest).digest("hex")}`;

  const bootstrapInputs: ChartInput[] = [
    {
      name: "charts-bootstrap",
      fingerprint: bootstrapFingerprint,
      chartDirectory: "/unused",
      manifestPath: "/unused",
    },
    {
      name: "apps",
      fingerprint: fingerprints.apps,
      chartDirectory: "/unused",
      manifestPath: "/unused",
    },
  ];
  const bases = new Map<string, ChartPlanningBase>([
    [
      "charts-bootstrap",
      {
        version,
        fingerprint: bootstrapFingerprint,
        digest: archiveDigest,
        archivePath: "/tmp/charts-bootstrap-2.0.0-1000042.tgz",
      },
    ],
    [
      "apps",
      {
        version: qualifiedVersion,
        fingerprint: fingerprints.apps,
        digest,
        artifactId: "ci/1/30/chart/apps",
      },
    ],
  ]);
  const result = planCharts(bootstrapInputs, bases);
  expect(result.publishOrder).toEqual([]);

  // First retry case: Attempt 1 uploaded HTTP archive, failed before OCI push (404 -> push -> 200).
  let pushedToOci = false;
  const commands: (readonly string[])[] = [];
  const firstRetryReceipt = receipt();
  await retainCurrentProducerArchives(firstRetryReceipt, bases, result, {
    version,
    ensureOciBootstrap: ({ archivePath, archiveDigest: expectedDigest }) =>
      ensureOciBootstrapChart({
        archivePath,
        archiveDigest: expectedDigest,
        version,
        runCommand: async (command) => {
          commands.push(command);
          pushedToOci = true;
        },
        transport: async () =>
          pushedToOci
            ? new Response(ociManifest, {
                status: 200,
                headers: { "docker-content-digest": ociManifestDigest },
              })
            : new Response("not found", { status: 404 }),
      }),
  });
  expect(commands).toEqual([
    [
      "helm",
      "push",
      "/tmp/charts-bootstrap-2.0.0-1000042.tgz",
      "oci://registry-1.docker.io/shepherdjerred",
    ],
  ]);
  expect(firstRetryReceipt.charts).toEqual([
    {
      name: "charts-bootstrap",
      revision: version,
      digest: ociManifestDigest,
      contentFingerprint: bootstrapFingerprint,
    },
  ]);

  // Second retry case: OCI tag already exists with matching layer digest (200 -> no re-push).
  const secondCommands: (readonly string[])[] = [];
  const secondRetryReceipt = receipt();
  await retainCurrentProducerArchives(secondRetryReceipt, bases, result, {
    version,
    ensureOciBootstrap: ({ archivePath, archiveDigest: expectedDigest }) =>
      ensureOciBootstrapChart({
        archivePath,
        archiveDigest: expectedDigest,
        version,
        runCommand: async (command) => {
          secondCommands.push(command);
        },
        transport: async () =>
          new Response(ociManifest, {
            status: 200,
            headers: { "docker-content-digest": ociManifestDigest },
          }),
      }),
  });
  expect(secondCommands).toEqual([]);
  expect(secondRetryReceipt.charts).toEqual([
    {
      name: "charts-bootstrap",
      revision: version,
      digest: ociManifestDigest,
      contentFingerprint: bootstrapFingerprint,
    },
  ]);

  // Tampered/mismatched OCI layer digest fails closed instead of recording a mismatched receipt.
  await expect(
    retainCurrentProducerArchives(receipt(), bases, result, {
      version,
      ensureOciBootstrap: ({ archivePath, archiveDigest: expectedDigest }) =>
        ensureOciBootstrapChart({
          archivePath,
          archiveDigest: expectedDigest,
          version,
          runCommand: unexpected,
          transport: async () =>
            Response.json({
              schemaVersion: 2,
              config: {
                mediaType: "application/vnd.cncf.helm.config.v1+json",
              },
              layers: [{ digest: `sha256:${"9".repeat(64)}` }],
            }),
        }),
    }),
  ).rejects.toThrow("expected producer archive digest");
});

test("a skipped chart whose base is not a qualified Delivery artifact cannot be retained", () => {
  const bases = new Map<string, ChartPlanningBase>([
    [
      "arcade",
      { version: "2.0.0-1000041", fingerprint: fingerprints.arcade, digest },
    ],
  ]);
  const result = planCharts(inputs, bases);
  expect(() =>
    retainDeliveryChartBases(receipt(), bases, result, version),
  ).toThrow("no qualified Delivery artifact");
});

test("dry runs plan every chart without any ChartMuseum or Delivery access", async () => {
  const { bases, plan: result } = await plan({
    dryRun: true,
    inventory: new Map([["arcade", { version }]]),
    client: catalogClient({ arcade: unexpected, apps: unexpected }),
  });
  expect(bases.size).toBe(0);
  expect(result.publishOrder).toEqual(["arcade", "apps"]);
});

test("without the Delivery catalog the base is ChartMuseum's newest archive", async () => {
  const { bases, plan: result } = await plan({
    deliveryCatalog: false,
    inventory: new Map([["arcade", { version: "2.0.0-1000041" }]]),
    archive: async (name) => ({
      version: "2.0.0-1000041",
      fingerprint: fingerprintOf(name),
      digest,
    }),
  });
  expect([...bases.keys()]).toEqual(["arcade"]);
  expect(result.publishOrder).toEqual(["apps"]);
});

test("bases come from the Delivery catalog owner and apps has none", async () => {
  const client = catalogClient({
    arcade: qualified("arcade"),
    apps: () => {
      throw new Error("the catalog does not register the root chart");
    },
  });
  const { bases } = await plan({ client, owners: publicationOwners() });
  expect(client.queries).toEqual([
    {
      serviceId: "arcade",
      component: "chart:arcade",
      kind: "chart",
      beforePipeline: 42,
    },
  ]);
  expect([...bases.keys()]).toEqual(["arcade"]);
});

test("switching expected chart origin to charts invalidates legacy chartmuseum bases once", () => {
  expect(
    isRetainableChartOrigin(
      "arcade",
      `https://chartmuseum.sjer.red/charts/arcade-${qualifiedVersion}.tgz`,
      "https://charts.tailnet-1a49.ts.net",
    ),
  ).toBe(false);
  expect(
    isRetainableChartOrigin(
      "arcade",
      `https://chartmuseum.tailnet-1a49.ts.net/charts/arcade-${qualifiedVersion}.tgz`,
      "https://charts.tailnet-1a49.ts.net",
    ),
  ).toBe(false);
  expect(
    isRetainableChartOrigin(
      "arcade",
      `https://charts.tailnet-1a49.ts.net/charts/arcade-${qualifiedVersion}.tgz`,
      "https://charts.tailnet-1a49.ts.net",
    ),
  ).toBe(true);
  expect(
    isRetainableChartOrigin(
      "charts-bootstrap",
      `https://charts.tailnet-1a49.ts.net/charts/charts-bootstrap-${qualifiedVersion}.tgz`,
      "https://charts.tailnet-1a49.ts.net",
      true,
    ),
  ).toBe(false);
  expect(
    isRetainableChartOrigin(
      "charts-bootstrap",
      "oci://registry-1.docker.io/shepherdjerred/charts-bootstrap",
      "https://charts.tailnet-1a49.ts.net",
      true,
    ),
  ).toBe(true);
});

function sha256Fingerprint(name: string): string {
  return `sha256:${createHash("sha256").update(name).digest("hex")}`;
}

function planningFixtures(prefix: string) {
  const chartNames = Array.from(
    { length: PLANNING_BASE_CONCURRENCY * 3 },
    (_, index) => `${prefix}-${String(index)}`,
  );
  const manyInputs = chartNames.map((name) => ({
    name,
    fingerprint: sha256Fingerprint(name),
    chartDirectory: "/unused",
    manifestPath: "/unused",
  }));
  const owners: PublicationOwners = {
    ...publicationOwners(),
    chart: (name: string) => name,
  };
  return { chartNames, manyInputs, owners };
}

function retainableChartArtifact(name: string) {
  return ArtifactVersionSchema.parse({
    id: `ci/1/30/chart/${name}`,
    buildId: `ci/1/30/${name}`,
    serviceId: name,
    component: `chart:${name}`,
    kind: "chart",
    uri: `https://charts.tailnet-1a49.ts.net/charts/${name}-${qualifiedVersion}.tgz`,
    digest,
    version: qualifiedVersion,
    sourceRevision: "b".repeat(40),
    createdAt: "2026-10-17T10:00:00.000Z",
    contentFingerprint: sha256Fingerprint(name),
  });
}

test("planningBases caps concurrent Delivery retainable lookups", async () => {
  const { chartNames, manyInputs, owners } = planningFixtures("svc");
  let inFlight = 0;
  let peakInFlight = 0;
  const client: ChartPlanningClient = {
    latestRetainableArtifact: async (query) => {
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      await delay(5);
      inFlight -= 1;
      return retainableChartArtifact(query.component.slice("chart:".length));
    },
  };
  const bases = await planningBases(manyInputs, {
    version,
    dryRun: false,
    deliveryCatalog: true,
    inventory: new Map(),
    archive: unexpected,
    client,
    pipelineNumber: 42,
    owners,
  });
  expect(peakInFlight).toBeGreaterThan(1);
  expect(peakInFlight).toBeLessThanOrEqual(PLANNING_BASE_CONCURRENCY);
  expect([...bases.keys()]).toEqual(chartNames);
});

test("planningBases stops starting new Delivery lookups after a worker fails", async () => {
  const { manyInputs, owners } = planningFixtures("fail-svc");
  let started = 0;
  const client: ChartPlanningClient = {
    latestRetainableArtifact: async (query) => {
      started += 1;
      if (started === 1) throw new DeliveryClientError(500, "INTERNAL", "boom");
      await delay(10);
      return retainableChartArtifact(query.component.slice("chart:".length));
    },
  };
  await expect(
    planningBases(manyInputs, {
      version,
      dryRun: false,
      deliveryCatalog: true,
      inventory: new Map(),
      archive: unexpected,
      client,
      pipelineNumber: 42,
      owners,
    }),
  ).rejects.toThrow("boom");
  await delay(25);
  expect(started).toBeLessThanOrEqual(PLANNING_BASE_CONCURRENCY);
});

test("every chart directory under src/cdk8s/helm resolves cleanly through publicationOwners", async () => {
  const helmRoot = path.resolve(import.meta.dirname, "../../src/cdk8s/helm");
  const entries = await readdir(helmRoot, { withFileTypes: true });
  const chartNames: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const chartYaml = path.join(helmRoot, entry.name, "Chart.yaml");
    if (await Bun.file(chartYaml).exists()) chartNames.push(entry.name);
  }
  expect(chartNames.length).toBeGreaterThan(0);
  const owners = publicationOwners();
  for (const chartName of chartNames) {
    expect(() => owners.chart(chartName)).not.toThrow();
  }
});
