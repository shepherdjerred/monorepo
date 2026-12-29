import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { createTempGitRepo, type TempGitRepo } from "../lib/test-git.ts";
import {
  formatChecklist,
  immutableRevisionFindings,
  registrationFindings,
} from "./service-registration.ts";
import { catalogDocumentFindings } from "./service-registration/catalog-document.ts";
import {
  loadRegistrationInputs,
  parseBakeTargets,
  parseSmokeCommands,
  recipeChartComponents,
  type RegistrationInputs,
} from "./service-registration/inputs.ts";
import { privateImageProvisioningFindings } from "./service-registration-private-images.ts";

/** One fully registered web service with an application image and a chart. */
function complete(): RegistrationInputs {
  return {
    services: [
      { id: "notes", package: "notes", images: ["notes"], charts: ["notes"] },
    ],
    environments: ["notes/prod"],
    deliveryDelegations: { notes: "notes/prod" },
    catalogEnvironmentOf: (environment) => environment,
    registryImages: new Set(["notes"]),
    privateRegistryImages: new Set(["notes"]),
    applicationTargets: new Set(["notes"]),
    infrastructureTargets: new Set(),
    bakeTargets: new Map([
      [
        "notes",
        { dockerfile: "packages/notes/Dockerfile", hasSmokeStage: true },
      ],
    ]),
    smokeCommands: new Set(["notes"]),
    helmCharts: new Set(["notes"]),
    recipeEnvironments: new Set(["notes/prod"]),
    recipeCharts: new Set(["notes"]),
    policyDelegations: { notes: "notes/prod" },
    workspaces: new Set(["packages/notes"]),
    exemptions: {
      imagesBuiltOutsideBake: {},
      pendingPrivateImages: {},
      chartsWithoutRecipe: {},
      policyOnlyDelegations: {},
    },
  };
}

function items(inputs: RegistrationInputs): string[] {
  return registrationFindings(inputs).map(
    ({ subject, item }) => `${subject}: ${item}`,
  );
}

describe("registrationFindings", () => {
  test("a fully registered service has no findings", () => {
    expect(registrationFindings(complete())).toEqual([]);
  });

  test.each<[string, Partial<RegistrationInputs>, RegExp]>([
    [
      "image registry",
      { registryImages: new Set() },
      /^notes: image:notes: add it to packages\/version-catalog\/src\/image-registry\.json$/u,
    ],
    [
      "build target",
      { applicationTargets: new Set(), smokeCommands: new Set() },
      /^notes: image:notes: register it in packages\/ops-model\/src\/image-targets\.json/u,
    ],
    [
      "bake target",
      { bakeTargets: new Map() },
      /^notes: image:notes: add target "notes" to docker-bake\.json$/u,
    ],
    [
      "smoke stage",
      {
        bakeTargets: new Map([
          [
            "notes",
            { dockerfile: "packages/notes/Dockerfile", hasSmokeStage: false },
          ],
        ]),
      },
      /^notes: image:notes: add a `smoke` stage to packages\/notes\/Dockerfile$/u,
    ],
    [
      "in-image smoke command",
      { smokeCommands: new Set() },
      /^notes: image:notes: add an in-image smoke command to ci\/scripts\/images\/smoke-app-in-image\.ts$/u,
    ],
    [
      "Helm chart",
      { helmCharts: new Set() },
      /^notes: chart:notes: add packages\/homelab\/src\/cdk8s\/helm\/notes\/Chart\.yaml$/u,
    ],
    [
      "recipe deploying the chart",
      { recipeCharts: new Set() },
      /^notes: chart:notes: no recipe under packages\/delivery\/registrations\/v2 deploys it/u,
    ],
    [
      "environment recipe",
      { recipeEnvironments: new Set() },
      /^notes: environment notes\/prod: add packages\/delivery\/registrations\/v2\/notes\/prod\/recipe\.json/u,
    ],
    [
      "root workspace",
      { workspaces: new Set() },
      /^notes: package notes: add packages\/notes to the root package\.json workspaces$/u,
    ],
    [
      "Delivery policy entry",
      { policyDelegations: {} },
      /^catalog: delegation notes: add it to packages\/homelab\/src\/delivery-target-policy\.ts as notes\/prod$/u,
    ],
    [
      "catalog delegation",
      { deliveryDelegations: {} },
      /^catalog: delegation notes: add it to legacy\.deliveryDelegations in packages\/ops-model\/catalog-document\.json as notes\/prod$/u,
    ],
  ])("reports a missing %s", (_name, override, expected) => {
    const found = items({ ...complete(), ...override });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(expected);
  });

  test("reports a delegation the policy sends elsewhere", () => {
    expect(
      items({ ...complete(), policyDelegations: { notes: "notes/beta" } }),
    ).toEqual([
      "catalog: delegation notes: packages/ops-model/catalog-document.json says notes/prod but packages/homelab/src/delivery-target-policy.ts says notes/beta",
    ]);
  });

  test("resolves a pre-cutover delegation id before checking the catalog", () => {
    const renamed: RegistrationInputs = {
      ...complete(),
      deliveryDelegations: { notes: "apps/notes" },
      policyDelegations: { notes: "apps/notes" },
      catalogEnvironmentOf: (environment) =>
        environment === "apps/notes" ? "notes/prod" : environment,
    };
    expect(registrationFindings(renamed)).toEqual([]);
    expect(
      items({ ...renamed, catalogEnvironmentOf: (environment) => environment }),
    ).toEqual([
      "catalog: delegation notes: apps/notes is not a catalog environment",
    ]);
  });

  test("an infrastructure image needs no in-image smoke command", () => {
    expect(
      registrationFindings({
        ...complete(),
        applicationTargets: new Set(),
        infrastructureTargets: new Set(["notes"]),
        smokeCommands: new Set(),
      }),
    ).toEqual([]);
  });

  test("reports registered images no catalog service declares", () => {
    expect(
      items({
        ...complete(),
        registryImages: new Set(["notes", "stray"]),
        infrastructureTargets: new Set(["orphan"]),
      }),
    ).toEqual([
      "catalog: image stray is in packages/version-catalog/src/image-registry.json but no catalog service has a first-party image:stray component",
      "catalog: image orphan is a build target in packages/ops-model/src/image-targets.json but no catalog service has a first-party image:orphan component",
    ]);
  });

  describe("exemptions", () => {
    test("an image built outside the bake needs only the registry", () => {
      const inputs: RegistrationInputs = {
        ...complete(),
        applicationTargets: new Set(),
        bakeTargets: new Map(),
        smokeCommands: new Set(),
        exemptions: {
          ...complete().exemptions,
          imagesBuiltOutsideBake: { notes: "built elsewhere" },
        },
      };
      expect(registrationFindings(inputs)).toEqual([]);
      expect(items({ ...inputs, registryImages: new Set() })).toEqual([
        "notes: image:notes: add it to packages/version-catalog/src/image-registry.json",
      ]);
    });

    test("a chart without a recipe and a policy-only delegation pass when listed", () => {
      expect(
        registrationFindings({
          ...complete(),
          recipeCharts: new Set(),
          deliveryDelegations: {},
          exemptions: {
            imagesBuiltOutsideBake: {},
            pendingPrivateImages: {},
            chartsWithoutRecipe: { notes: "inactive" },
            policyOnlyDelegations: { notes: "inactive" },
          },
        }),
      ).toEqual([]);
    });

    test("a pre-provisioned private image in pendingPrivateImages passes before its service lands", () => {
      expect(
        registrationFindings({
          ...complete(),
          registryImages: new Set(["notes", "preprov"]),
          privateRegistryImages: new Set(["notes", "preprov"]),
          exemptions: {
            ...complete().exemptions,
            pendingPrivateImages: {
              preprov: "pre-provisioning Docker Hub repo ahead of bake target",
            },
          },
        }),
      ).toEqual([]);
    });

    test("every stale exemption fails", () => {
      expect(
        items({
          ...complete(),
          registryImages: new Set(["notes", "pub"]),
          privateRegistryImages: new Set(["notes"]),
          exemptions: {
            imagesBuiltOutsideBake: { notes: "x", gone: "x" },
            pendingPrivateImages: { notes: "x", pub: "x", gone: "x" },
            chartsWithoutRecipe: { notes: "x", gone: "x" },
            policyOnlyDelegations: { notes: "x", gone: "x" },
          },
        }),
      ).toEqual([
        "catalog: image pub is in packages/version-catalog/src/image-registry.json but no catalog service has a first-party image:pub component",
        'exemptions: imagesBuiltOutsideBake["notes"]: it has a bake target now; delete the exemption from scripts/checks/service-registration-exemptions.json',
        'exemptions: imagesBuiltOutsideBake["gone"]: not a first-party catalog image; delete the exemption from scripts/checks/service-registration-exemptions.json',
        'exemptions: pendingPrivateImages["notes"]: claimed by a catalog service or build target now; delete the exemption from scripts/checks/service-registration-exemptions.json',
        'exemptions: pendingPrivateImages["pub"]: not marked visibility "private" in packages/version-catalog/src/image-registry.json; delete the exemption from scripts/checks/service-registration-exemptions.json',
        'exemptions: pendingPrivateImages["gone"]: not in packages/version-catalog/src/image-registry.json; delete the exemption from scripts/checks/service-registration-exemptions.json',
        'exemptions: chartsWithoutRecipe["notes"]: a recipe deploys it now; delete the exemption from scripts/checks/service-registration-exemptions.json',
        'exemptions: chartsWithoutRecipe["gone"]: not a first-party catalog chart; delete the exemption from scripts/checks/service-registration-exemptions.json',
        'exemptions: policyOnlyDelegations["notes"]: the catalog delegates it now; delete the exemption from scripts/checks/service-registration-exemptions.json',
        'exemptions: policyOnlyDelegations["gone"]: the Delivery policy no longer names it; delete the exemption from scripts/checks/service-registration-exemptions.json',
      ]);
    });
  });
});

describe("formatChecklist", () => {
  test("groups items under their subject as unchecked boxes", () => {
    expect(
      formatChecklist([
        { subject: "notes", item: "first" },
        { subject: "catalog", item: "second" },
        { subject: "notes", item: "third" },
      ]),
    ).toBe("notes\n  [ ] first\n  [ ] third\n\ncatalog\n  [ ] second");
  });
});

describe("parseBakeTargets", () => {
  const bake = JSON.stringify({
    target: {
      _app: { context: "." },
      notes: { inherits: ["_app"], dockerfile: "packages/notes/Dockerfile" },
      driver: { context: "packages/homelab/images/driver" },
      server: {
        context: "packages/storm",
        contexts: { flags: "packages/flags/src" },
        dockerfile: "server/Dockerfile",
      },
    },
  });

  test("resolves each target's Dockerfile and skips templates", () => {
    expect(Object.fromEntries(parseBakeTargets(bake))).toEqual({
      notes: { dockerfile: "packages/notes/Dockerfile" },
      driver: { dockerfile: "packages/homelab/images/driver/Dockerfile" },
      server: { dockerfile: "packages/storm/server/Dockerfile" },
    });
  });
});

describe("parseSmokeCommands", () => {
  test("reads the keys of the commands table only", () => {
    const source = [
      "const other = {",
      "  ignored: {",
      "  },",
      "};",
      "const commands: Record<string, Command> = {",
      "  delivery: {",
      "    env: {",
      "    },",
      "  },",
      '  "alert-dashboard": {',
      "  },",
      '  mailbox: healthOnlySmoke("mailbox", 17_496),',
      '  "wrong-app": healthOnlySmoke("mailbox", 17_496),',
      "};",
      "const after = {",
      "  alsoIgnored: {",
      "  },",
      "};",
    ].join("\n");
    expect([...parseSmokeCommands(source)]).toEqual([
      "delivery",
      "alert-dashboard",
      "mailbox",
    ]);
  });
});

describe("recipeChartComponents", () => {
  test("finds the chart of a plain and of a compound recipe", () => {
    expect(
      recipeChartComponents({
        definition: {
          kind: "kubernetes-application",
          chartComponent: "chart:a",
        },
      }),
    ).toEqual(["chart:a"]);
    expect(
      recipeChartComponents({
        definition: {
          kind: "compound",
          subRecipes: [
            { definition: { chartComponent: "chart:b" } },
            { definition: { chartComponent: "chart:c" } },
          ],
        },
      }),
    ).toEqual(["chart:b", "chart:c"]);
  });
});

describe("monotonic immutable revisions", () => {
  const configRel =
    "packages/delivery/registrations/v2/prometheus/prod/configuration.json";
  const recipeRel =
    "packages/delivery/registrations/v2/prometheus/prod/recipe.json";
  let sandbox: TempGitRepo | undefined;

  afterEach(async () => {
    if (sandbox !== undefined) {
      await sandbox.cleanup();
      sandbox = undefined;
    }
  });

  async function putJson(
    rel: string,
    body: unknown,
    pretty = false,
  ): Promise<void> {
    if (sandbox === undefined) {
      throw new Error("sandbox not initialized");
    }
    const text = pretty
      ? `${JSON.stringify(body, null, 2)}\n`
      : `${JSON.stringify(body)}\n`;
    await Bun.write(path.join(sandbox.directory, rel), text);
  }

  async function seedMainBase(): Promise<TempGitRepo> {
    const repo = await createTempGitRepo("service-reg-rev-");
    sandbox = repo;
    await putJson(configRel, {
      id: "prometheus/prod/8",
      content: { retention: "7d", scrapeInterval: "30s" },
      forwardOnly: [],
    });
    await putJson(recipeRel, {
      id: "prometheus/prod/4",
      definition: { kind: "kubernetes-application", chart: "prometheus" },
    });
    await repo.git(["add", "."]);
    await repo.git(["commit", "-m", "seed v2 registrations"]);
    await repo.git(["update-ref", "refs/remotes/origin/main", "HEAD"]);
    return repo;
  }

  test("formatting and key-order-only edits pass without a revision bump", async () => {
    const repo = await seedMainBase();
    await repo.git(["checkout", "-b", "chore/reformat"]);
    await putJson(
      configRel,
      {
        forwardOnly: [],
        content: { scrapeInterval: "30s", retention: "7d" },
        id: "prometheus/prod/8",
      },
      true,
    );
    await putJson(
      recipeRel,
      {
        definition: { chart: "prometheus", kind: "kubernetes-application" },
        id: "prometheus/prod/4",
      },
      true,
    );
    expect(
      await immutableRevisionFindings({
        root: repo.directory,
        env: { ...repo.env, CI_CHANGED_BASE: "" },
      }),
    ).toEqual([]);
  });

  test("in-place payload changes fail and recommend the next revision for recipe and configuration", async () => {
    const repo = await seedMainBase();
    await repo.git(["checkout", "-b", "fix/in-place"]);
    await putJson(configRel, {
      id: "prometheus/prod/8",
      content: { retention: "14d", scrapeInterval: "30s" },
      forwardOnly: [],
    });
    await putJson(recipeRel, {
      id: "prometheus/prod/4",
      definition: { kind: "kubernetes-application", chart: "prometheus-next" },
    });
    const findings = await immutableRevisionFindings({
      root: repo.directory,
      env: { ...repo.env, CI_CHANGED_BASE: "" },
    });
    expect(findings).toEqual([
      {
        subject: "prometheus/prod",
        item: expect.stringContaining("changed in place relative to"),
      },
      {
        subject: "prometheus/prod",
        item: expect.stringContaining("changed in place relative to"),
      },
    ]);
    expect(findings[0]?.item).toContain(
      'bump "id" and configurationRevisionId in packages/ops-model/catalog-document.json to "prometheus/prod/9"',
    );
    expect(findings[1]?.item).toContain(
      'bump "id" and recipeRevisionId in packages/ops-model/catalog-document.json to "prometheus/prod/5"',
    );
  });

  test("numeric downgrade and prefix drift fail recommending the next monotonic revision", async () => {
    const repo = await seedMainBase();
    await repo.git(["checkout", "-b", "fix/downgrade"]);
    await putJson(configRel, {
      id: "prometheus/prod/7",
      content: { retention: "30d", scrapeInterval: "30s" },
      forwardOnly: [],
    });
    await putJson(recipeRel, {
      id: "prometheus/beta/5",
      definition: { kind: "kubernetes-application", chart: "prometheus-v2" },
    });
    const findings = await immutableRevisionFindings({
      root: repo.directory,
      env: { ...repo.env, CI_CHANGED_BASE: "" },
    });
    expect(findings).toHaveLength(2);
    expect(findings[0]?.item).toContain(
      '"prometheus/prod/7" is non-monotonic after "prometheus/prod/8"',
    );
    expect(findings[0]?.item).toContain(
      'configurationRevisionId in packages/ops-model/catalog-document.json to "prometheus/prod/9"',
    );
    expect(findings[1]?.item).toContain(
      '"prometheus/beta/5" does not match monotonic prefix "prometheus/prod/<N>"',
    );
    expect(findings[1]?.item).toContain(
      'recipeRevisionId in packages/ops-model/catalog-document.json to "prometheus/prod/5"',
    );
  });

  test("reverted historical revisions on main cannot be reused and require maxHistorical + 1", async () => {
    const repo = await seedMainBase();
    await putJson(configRel, {
      id: "prometheus/prod/9",
      content: { retention: "14d", scrapeInterval: "30s" },
      forwardOnly: [],
    });
    await putJson(recipeRel, {
      id: "prometheus/prod/5",
      definition: { kind: "kubernetes-application", chart: "prometheus-v2" },
    });
    await repo.git(["add", "."]);
    await repo.git(["commit", "-m", "advance to 9 and 5"]);
    await repo.git(["revert", "--no-edit", "HEAD"]);
    await repo.git(["update-ref", "refs/remotes/origin/main", "HEAD"]);

    await repo.git(["checkout", "-b", "feat/after-revert"]);
    await putJson(configRel, {
      id: "prometheus/prod/9",
      content: { retention: "30d", scrapeInterval: "15s" },
      forwardOnly: [],
    });
    await putJson(recipeRel, {
      id: "prometheus/prod/5",
      definition: { kind: "kubernetes-application", chart: "prometheus-v3" },
    });

    const rejected = await immutableRevisionFindings({
      root: repo.directory,
      env: { ...repo.env, CI_CHANGED_BASE: "" },
    });
    expect(rejected).toHaveLength(2);
    expect(rejected[0]?.item).toContain(
      '"prometheus/prod/9" reuses reverted historical revision (max seen "prometheus/prod/9")',
    );
    expect(rejected[0]?.item).toContain(
      'bump "id" and configurationRevisionId in packages/ops-model/catalog-document.json to "prometheus/prod/10"',
    );
    expect(rejected[1]?.item).toContain(
      '"prometheus/prod/5" reuses reverted historical revision (max seen "prometheus/prod/5")',
    );
    expect(rejected[1]?.item).toContain(
      'bump "id" and recipeRevisionId in packages/ops-model/catalog-document.json to "prometheus/prod/6"',
    );

    await putJson(configRel, {
      id: "prometheus/prod/10",
      content: { retention: "30d", scrapeInterval: "15s" },
      forwardOnly: [],
    });
    await putJson(recipeRel, {
      id: "prometheus/prod/6",
      definition: { kind: "kubernetes-application", chart: "prometheus-v3" },
    });
    expect(
      await immutableRevisionFindings({
        root: repo.directory,
        env: { ...repo.env, CI_CHANGED_BASE: "" },
      }),
    ).toEqual([]);
  });
});

describe("this repository", () => {
  test("every catalog service is completely registered", async () => {
    const inputs = await loadRegistrationInputs();
    // Guard against a loader that silently reads nothing.
    expect(inputs.services.length).toBeGreaterThan(40);
    expect(inputs.bakeTargets.size).toBeGreaterThan(15);
    expect(inputs.smokeCommands.size).toBeGreaterThan(10);
    expect(inputs.recipeCharts.size).toBeGreaterThan(50);
    expect(formatChecklist(registrationFindings(inputs))).toBe("");
    expect(await immutableRevisionFindings()).toEqual([]);
    expect(await privateImageProvisioningFindings({ inputs })).toEqual([]);
  });
});

describe("privateImageProvisioningFindings", () => {
  test("rejects adding a new private image and build target in one PR and checks dockerhub synth", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "private-image-prov-"));
    try {
      const git = (...args: string[]) => {
        const res = Bun.spawnSync(["git", ...args], {
          cwd: repo,
          windowsHide: true,
        });
        expect(res.exitCode, res.stderr.toString()).toBe(0);
        return res.stdout.toString().trim();
      };
      git("init", "--quiet");
      await Bun.write(
        path.join(repo, "packages/version-catalog/src/image-registry.json"),
        JSON.stringify({
          images: [{ name: "existing", visibility: "private" }],
        }),
        { createPath: true },
      );
      await Bun.write(
        path.join(repo, "packages/homelab/src/tofu/dockerhub/main.tf.json"),
        JSON.stringify({
          locals: {
            registry: { images: [{ name: "existing", visibility: "private" }] },
          },
        }),
        { createPath: true },
      );
      git("add", ".");
      git(
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "--quiet",
        "-m",
        "base",
      );
      const base = git("rev-parse", "HEAD");

      const onePrFindings = await privateImageProvisioningFindings({
        root: repo,
        env: { CI_CHANGED_BASE: base },
        inputs: {
          privateRegistryImages: new Set(["existing", "brand-new"]),
          applicationTargets: new Set(["brand-new"]),
          infrastructureTargets: new Set(),
          exemptions: {
            imagesBuiltOutsideBake: {},
            pendingPrivateImages: {},
            chartsWithoutRecipe: {},
            policyOnlyDelegations: {},
          },
        },
      });
      expect(onePrFindings).toHaveLength(1);
      expect(onePrFindings[0]?.item).toContain("pre-provisioning PR first");

      const checkPendingProvisioning = () =>
        privateImageProvisioningFindings({
          root: repo,
          env: { CI_CHANGED_BASE: base },
          inputs: {
            privateRegistryImages: new Set(["existing", "brand-new"]),
            applicationTargets: new Set(),
            infrastructureTargets: new Set(),
            exemptions: {
              imagesBuiltOutsideBake: {},
              pendingPrivateImages: { "brand-new": "pre-provisioning" },
              chartsWithoutRecipe: {},
              policyOnlyDelegations: {},
            },
          },
        });

      const unsynthedFindings = await checkPendingProvisioning();
      expect(unsynthedFindings).toHaveLength(1);
      expect(unsynthedFindings[0]?.item).toContain(
        "packages/homelab-cdktn synth",
      );

      await Bun.write(
        path.join(repo, "packages/homelab/src/tofu/dockerhub/main.tf.json"),
        JSON.stringify({
          locals: {
            registry: {
              images: [
                { name: "existing", visibility: "private" },
                { name: "brand-new", visibility: "private" },
              ],
            },
          },
        }),
      );
      expect(await checkPendingProvisioning()).toEqual([]);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });
});

function fixtureSiteRecipe(
  id: string,
  bucket: string,
  archiveComponent: string,
) {
  return {
    id,
    definition: {
      kind: "static-site",
      bucket,
      archiveComponent,
      immutablePrefixes: [],
      extraExcludes: [],
      entrypoints: ["index.html"],
      verification: {
        url: `https://${bucket}.example.com/`,
        expectedStatus: 200,
      },
    },
  };
}

describe("catalogDocumentFindings", () => {
  test("passes on the live repository catalog and registrations/v2", async () => {
    expect(await catalogDocumentFindings()).toEqual([]);
  });

  test("catches missing configuration.json, cyclic edges, and undeclared recipe components", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "catalog-doc-findings-"));
    try {
      const core = {
        groups: [{ id: "demo", title: "Demo", kind: "product", aliases: [] }],
        services: [
          {
            id: "demo",
            title: "Demo",
            group: "demo",
            lifecycle: "active",
            selfHosted: false,
            components: [{ name: "archive:demo-a", producer: "first-party" }],
          },
        ],
        environments: [
          {
            id: "demo/a",
            role: "durable",
            lifecycle: "active",
            automatic: true,
            approvalPolicy: "none",
            recipeRevisionId: "demo/a/1",
            configurationRevisionId: "demo/a/1",
          },
          {
            id: "demo/b",
            role: "durable",
            lifecycle: "active",
            automatic: true,
            approvalPolicy: "none",
            recipeRevisionId: "demo/b/1",
            configurationRevisionId: "demo/b/1",
          },
        ],
        edges: [
          { dependent: "demo/a", prerequisite: "demo/b", rule: "any-accepted" },
          { dependent: "demo/b", prerequisite: "demo/a", rule: "any-accepted" },
        ],
      };
      await Bun.write(
        path.join(repo, "packages/ops-model/catalog-document.json"),
        JSON.stringify(core),
      );
      await Bun.write(
        path.join(
          repo,
          "packages/delivery/registrations/v2/demo/a/recipe.json",
        ),
        JSON.stringify(
          fixtureSiteRecipe("demo/a/1", "demo-a", "archive:demo-a"),
        ),
      );
      // Missing configuration.json for demo/a and demo/b
      const missingFiles = await catalogDocumentFindings(repo);
      expect(missingFiles.length).toBeGreaterThan(0);
      expect(missingFiles[0]?.item).toContain("missing");

      await Bun.write(
        path.join(
          repo,
          "packages/delivery/registrations/v2/demo/a/configuration.json",
        ),
        JSON.stringify({ id: "demo/a/1", content: {}, forwardOnly: [] }),
      );
      await Bun.write(
        path.join(
          repo,
          "packages/delivery/registrations/v2/demo/b/recipe.json",
        ),
        JSON.stringify(
          fixtureSiteRecipe("demo/b/1", "demo-b", "archive:undeclared"),
        ),
      );
      await Bun.write(
        path.join(
          repo,
          "packages/delivery/registrations/v2/demo/b/configuration.json",
        ),
        JSON.stringify({ id: "demo/b/1", content: {}, forwardOnly: [] }),
      );

      const cycleAndComponentFindings = await catalogDocumentFindings(repo);
      const joined = cycleAndComponentFindings.map((f) => f.item).join("\n");
      expect(joined).toMatch(/cycle/iu);
      expect(joined).toMatch(/archive:undeclared/u);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });
});
