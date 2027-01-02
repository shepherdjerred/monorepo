import { describe, expect, test } from "vitest";
import path from "node:path";
import { z } from "zod";
import {
  applyDefaultEnvironment,
  assertExcludedSuitesAreUncovered,
  cargoTestJUnit,
  completeJUnitReport,
  namespaceJUnit,
  removeExistingReport,
  reportedWorkspacesForReports,
  syntheticJUnit,
} from "./ci-reporting.ts";
import {
  loadTestManifest,
  sanitizeWorkspace,
  TestManifestSchema,
  WORKSPACE_TESTS_FILE,
  workspaceDirectories as declaredWorkspaceDirectories,
  type TestStep,
} from "./test-manifest-schema.ts";
import { runSelectedTestSteps } from "./run-ci-test.ts";

const repositoryRoot = path.resolve(import.meta.dir, "..", "..");
const RootPackageSchema = z.object({ workspaces: z.array(z.string()) });
const WorkspacePackageSchema = z.object({
  scripts: z.record(z.string(), z.string()).optional(),
});

/**
 * A workspace runs its manifest steps through one test:ci script (and one
 * test:extended script when it has extended steps), or through
 * test:ci:<group> / test:extended:<group> scripts that Turbo reaches via a
 * transit task. A tier's script exists exactly when the tier has a step:
 * run-ci-test.ts refuses a tier with nothing to run, and a tier without a
 * script never runs.
 */
function expectTestCiScripts(
  scripts: Readonly<Record<string, string>>,
  steps: readonly TestStep[],
  relativeRunner: string,
): void {
  const groups = [...new Set(steps.map((step) => step.group))];
  for (const group of groups) {
    const groupSteps = steps.filter((step) => step.group === group);
    const hasCi = groupSteps.some(
      (step) => step.tier === undefined || step.tier === "ci",
    );
    const hasExtended = groupSteps.some((step) => step.tier === "extended");
    const suffix = group === undefined ? "" : `:${group}`;
    const groupArguments = group === undefined ? "" : ` --group ${group}`;
    expect(scripts[`test:ci${suffix}`], `test:ci${suffix}`).toBe(
      hasCi ? `bun ${relativeRunner}${groupArguments}` : undefined,
    );
    expect(scripts[`test:extended${suffix}`], `test:extended${suffix}`).toBe(
      hasExtended
        ? `bun ${relativeRunner}${groupArguments} --tier extended`
        : undefined,
    );
  }
  if (groups.some((group) => group !== undefined)) {
    expect(scripts["test:ci"]).toBeUndefined();
    expect(scripts["test:extended"]).toBeUndefined();
  }
}

/**
 * Turbo reaches a grouped workspace's per-group scripts through a transit
 * task of the tier's name, so a grouped workspace with extended steps needs
 * `test:extended` in its turbo.json just as it needs `test:ci`.
 */
async function expectTransitTierTasks(
  directory: string,
  steps: readonly TestStep[],
): Promise<void> {
  if (!steps.some((step) => step.group !== undefined)) return;
  const PackageTurboSchema = z.object({
    tasks: z.record(z.string(), z.unknown()),
  });
  const config = PackageTurboSchema.parse(
    Bun.JSONC.parse(
      await Bun.file(path.join(repositoryRoot, directory, "turbo.json")).text(),
    ),
  );
  if (steps.some((step) => step.tier === "extended")) {
    expect(config.tasks["test:extended"], `${directory} transit`).toBeDefined();
  }
}

describe("CI reporting boundaries", () => {
  test("applies defaults to unset and empty environment values", () => {
    const environment: Record<string, string | undefined> = {
      EMPTY: "",
      EXISTING: "configured",
    };
    applyDefaultEnvironment(environment, {
      EMPTY: "empty-default",
      EXISTING: "existing-default",
      UNSET: "unset-default",
    });
    expect(environment).toEqual({
      EMPTY: "empty-default",
      EXISTING: "configured",
      UNSET: "unset-default",
    });
  });

  test("rejects unknown properties at every manifest object boundary", () => {
    const validManifest = {
      $schema: "./ci-test-manifest.schema.json",
      version: 2,
      workspaces: [
        {
          package: "package",
          directory: "packages/package",
          steps: [{ runner: "vitest" }],
        },
      ],
      testlessWorkspaces: [
        {
          package: "no-tests",
          directory: "packages/no-tests",
          reason: "No tests exist.",
        },
      ],
      separateTests: [
        {
          package: "separate-tests",
          directory: "packages/separate-tests",
          reason: "Tests run in a separate lane.",
        },
      ],
    };

    expect(
      TestManifestSchema.safeParse({ ...validManifest, typo: true }).success,
    ).toBe(false);
    expect(
      TestManifestSchema.safeParse({
        ...validManifest,
        workspaces: [{ ...validManifest.workspaces[0], defaultENV: {} }],
      }).success,
    ).toBe(false);
    expect(
      TestManifestSchema.safeParse({
        ...validManifest,
        workspaces: [
          {
            ...validManifest.workspaces[0],
            steps: [{ runner: "vitest", arg: "test.ts" }],
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      TestManifestSchema.safeParse({
        ...validManifest,
        testlessWorkspaces: [
          { ...validManifest.testlessWorkspaces[0], typo: true },
        ],
      }).success,
    ).toBe(false);
    expect(
      TestManifestSchema.safeParse({
        ...validManifest,
        separateTests: [{ ...validManifest.separateTests[0], typo: true }],
      }).success,
    ).toBe(false);
  });

  test("committed manifest never runs a suite it documents as excluded", async () => {
    const manifest = await loadTestManifest(repositoryRoot);
    expect(() => {
      assertExcludedSuitesAreUncovered(manifest);
    }).not.toThrow();

    for (const workspace of manifest.workspaces) {
      for (const excluded of workspace.excludedSuites ?? []) {
        const suitePath = path.join(
          repositoryRoot,
          workspace.directory,
          excluded.path,
        );
        // A documented exclusion must reference a real suite file or directory
        // so it cannot rot into a stale claim once the test is renamed or removed.
        expect(await Bun.file(suitePath).stat()).toBeDefined();
      }
    }
  });

  test("rejects an excluded suite that a reporting step still runs", () => {
    const manifest = TestManifestSchema.parse({
      $schema: "./ci-test-manifest.schema.json",
      version: 2,
      workspaces: [
        {
          package: "package",
          directory: "packages/package",
          steps: [{ runner: "vitest", args: ["src", "contract-tests"] }],
          excludedSuites: [
            { path: "contract-tests", reason: "runs in a dedicated lane" },
          ],
        },
      ],
      testlessWorkspaces: [],
      separateTests: [],
    });
    expect(() => {
      assertExcludedSuitesAreUncovered(manifest);
    }).toThrow(/excluded suite but a reporting step already runs it/);
  });

  test("allows a documented suite excluded by a broad Vitest filter", () => {
    const manifest = TestManifestSchema.parse({
      $schema: "./ci-test-manifest.schema.json",
      version: 2,
      workspaces: [
        {
          package: "package",
          directory: "packages/package",
          steps: [
            {
              runner: "vitest",
              args: ["src", "--exclude", "src/emulator/audio.test.ts"],
            },
          ],
          excludedSuites: [
            {
              path: "src/emulator/audio.test.ts",
              reason: "Runs in a dedicated image verification stage.",
            },
          ],
        },
      ],
      testlessWorkspaces: [],
      separateTests: [],
    });
    expect(() => {
      assertExcludedSuitesAreUncovered(manifest);
    }).not.toThrow();
  });
});

describe("CI test reporting", () => {
  test("creates filesystem-safe workspace names", () => {
    expect(sanitizeWorkspace("@scope/package")).toBe("scope__package");
  });

  test("namespaces suite and class names", () => {
    const xml =
      '<testsuite name="unit"><testcase classname="thing" name="works"/></testsuite>';
    const namespaced = namespaceJUnit(xml, "@scope/package");
    expect(namespaced).toContain('name="@scope/package::unit"');
    expect(namespaced).toContain('classname="@scope/package::thing"');
  });

  test("preserves diagnostic text while namespacing", () => {
    const diagnostic = "  001\n    indented output  ";
    const xml = `<testsuite name="unit"><testcase classname="thing" name="fails"><failure>${diagnostic}</failure><system-out>${diagnostic}</system-out></testcase></testsuite>`;
    const namespaced = namespaceJUnit(xml, "@scope/package");

    expect(namespaced).toContain(`<failure>${diagnostic}</failure>`);
    expect(namespaced).toContain(`<system-out>${diagnostic}</system-out>`);
  });

  test("escapes workspace and command names through the XML builder", () => {
    const xml = syntheticJUnit('package<&"', 'command<&"', 0.5, 2);
    expect(xml).toContain('name="package&lt;&amp;&quot;"');
    expect(xml).toContain('name="command&lt;&amp;&quot;"');
    expect(() => namespaceJUnit(xml, "workspace")).not.toThrow();
  });

  test("rejects empty suites", () => {
    expect(() =>
      namespaceJUnit('<testsuite name="unit"></testsuite>', "package"),
    ).toThrow("no test cases");
  });

  test("rejects malformed XML", () => {
    expect(() =>
      namespaceJUnit(
        '<testsuite name="unit"><testcase></testsuite>',
        "package",
      ),
    ).toThrow("malformed JUnit XML");
  });

  test("records command failures", () => {
    const xml = syntheticJUnit("package", "shell", 1.25, 7);
    expect(xml).toContain('failures="1"');
    expect(xml).toContain("status 7");
  });

  test.each([130, 143])("records exit %i as a cancelled skip", (exitCode) => {
    for (const xml of [
      syntheticJUnit("package", "shell", 1.25, exitCode),
      cargoTestJUnit({ stdout: "", stderr: "" }, "cargo", 1, exitCode),
    ]) {
      expect(xml).toContain('failures="0"');
      expect(xml).toContain('skipped="1"');
      expect(xml).toContain('<skipped message="cancelled"');
      expect(xml).not.toContain("<failure");
    }
  });

  test("converts individual cargo results to JUnit", () => {
    const xml = cargoTestJUnit(
      {
        stdout: "",
        stderr: [
          "running 3 tests",
          "test crate::passes ... ok",
          "test crate::fails ... FAILED",
          "test crate::ignored ... ignored, platform only",
        ].join("\n"),
      },
      "cargo",
      2.5,
      101,
    );
    const namespaced = namespaceJUnit(xml, "@scope/package");
    expect(namespaced).toContain('name="crate::passes"');
    expect(namespaced).toContain('name="crate::fails"');
    expect(namespaced).toContain("<failure");
    expect(namespaced).toContain("<skipped");
  });

  test("records a Cargo invocation failure after earlier tests pass", () => {
    const xml = cargoTestJUnit(
      {
        stdout: ["running 1 test", "test crate::passes ... ok"].join("\n"),
        stderr: "error: linker exited with status 1",
      },
      "cargo",
      1,
      101,
    );
    const namespaced = namespaceJUnit(xml, "@scope/package");
    expect(namespaced).toContain('tests="2"');
    expect(namespaced).toContain('failures="1"');
    expect(namespaced).toContain('name="cargo invocation"');
  });

  test("removes a stale report before a test step runs", async () => {
    const reportPath = path.join(
      repositoryRoot,
      ".ci-reports",
      `stale-${process.pid.toString()}.xml`,
    );
    await Bun.write(reportPath, "<testsuite/>");
    await removeExistingReport(reportPath);
    expect(await Bun.file(reportPath).exists()).toBe(false);
    await removeExistingReport(reportPath);
  });

  test("derives reported workspaces from emitted report paths", () => {
    const manifest = TestManifestSchema.parse({
      $schema: "./ci-test-manifest.schema.json",
      version: 2,
      workspaces: [
        {
          package: "@scope/package",
          directory: "packages/package",
          steps: [{ runner: "vitest" }],
        },
      ],
      testlessWorkspaces: [],
      separateTests: [
        {
          package: "site",
          directory: "packages/site",
          reason: "Tests run separately.",
        },
      ],
    });
    expect(
      reportedWorkspacesForReports(manifest, [
        "scope__package/vitest-1.xml",
        "site/playwright.xml",
        "scope__package/vitest-2.xml",
      ]),
    ).toEqual(["@scope/package", "site"]);
    expect(() =>
      reportedWorkspacesForReports(manifest, ["unknown/test.xml"]),
    ).toThrow("unknown workspace");
  });

  test("synthesizes a failing JUnit case when a runner emits no report", async () => {
    const missingReport = path.join(
      repositoryRoot,
      ".ci-reports",
      `missing-${process.pid.toString()}.xml`,
    );
    try {
      const completed = await completeJUnitReport({
        runner: "vitest",
        reportPath: missingReport,
        workspace: "package",
        name: "unit",
        durationSeconds: 1,
        exitCode: 17,
      });

      expect(completed).toEqual({ exitCode: 17 });
      const xml = await Bun.file(missingReport).text();
      expect(xml).toContain('name="package::unit"');
      expect(xml).toContain('message="command exited with status 17"');
    } finally {
      const report = Bun.file(missingReport);
      if (await report.exists()) {
        await report.delete();
      }
    }
  });
});

describe("workspace ci-tests.json files", () => {
  test("every ci-tests.json belongs to a workspace and names the shared schema", async () => {
    const listing =
      await Bun.$`git ls-files --cached --others --exclude-standard -- ${`*${WORKSPACE_TESTS_FILE}`}`
        .cwd(repositoryRoot)
        .text();
    const tracked = listing
      .split("\n")
      .filter((file) => file.endsWith(`/${WORKSPACE_TESTS_FILE}`));
    const workspaces = new Set(
      await declaredWorkspaceDirectories(repositoryRoot),
    );
    expect(tracked.length).toBeGreaterThan(0);
    for (const file of tracked) {
      const directory = path.dirname(file);
      expect(workspaces.has(directory), file).toBe(true);
      const { $schema: schemaPath } = z
        .object({ $schema: z.string() })
        .loose()
        .parse(await Bun.file(path.join(repositoryRoot, file)).json());
      expect(path.join(directory, schemaPath), file).toBe(
        "scripts/ci-tests.schema.json",
      );
    }
  });
});

describe("root script test inputs", () => {
  test("re-run the repository-wide manifest tests when any entry changes", async () => {
    const ScriptsTurboSchema = z.object({
      tasks: z.record(
        z.string(),
        z
          .object({
            dependsOn: z.array(z.string()).optional(),
            inputs: z.array(z.string()).optional(),
          })
          .loose(),
      ),
    });
    const config = ScriptsTurboSchema.parse(
      Bun.JSONC.parse(
        await Bun.file(path.join(repositoryRoot, "scripts/turbo.json")).text(),
      ),
    );
    const ciTasks = config.tasks["test:ci"]?.dependsOn ?? ["test:ci"];
    for (const task of ["test", ...ciTasks]) {
      expect(config.tasks[task]?.inputs, task).toContain(
        `$TURBO_ROOT$/packages/**/${WORKSPACE_TESTS_FILE}`,
      );
    }
  });
});

const HOMELAB_VITEST_ARGS = [
  "scripts/argocd/argocd-delivery.test.ts",
  "scripts/argocd/operator-run.test.ts",
  "scripts/argocd/argocd-manifest-overrides.test.ts",
  "scripts/argocd/argocd-ignored-differences.test.ts",
  "scripts/scripts-typecheck.test.ts",
  "scripts/helm/helm-release-core.test.ts",
  "scripts/helm/helm-set-version.test.ts",
  "scripts/helm/lint-helm.test.ts",
  "scripts/zfs-nvme-lz4.test.ts",
  "scripts/zfs-pg-recordsize.test.ts",
  "scripts/zfs-pv-selinux-mount-options.test.ts",
  "scripts/argocd/argocd-apply-safety.test.ts",
  "scripts/argocd/argocd-comparison.test.ts",
  "scripts/argocd/argocd-field-managers.test.ts",
  "scripts/argocd/argocd-rendered-targets.test.ts",
  "scripts/argocd/argocd-auto-sync-policy.test.ts",
  "scripts/argocd/argocd-sync-policy.test.ts",
  "scripts/argocd/argocd-release-result.test.ts",
  "scripts/argocd/argocd-application-read.test.ts",
  "scripts/argocd/argocd-verified-receipt.test.ts",
  "scripts/tofu/tofu-stack.test.ts",
  "scripts/tofu/local-providers.test.ts",
  "scripts/tofu/asuswrt-provider.test.ts",
  "scripts/tofu/tofu-external-files.test.ts",
  "scripts/tofu/delivery-stack.test.ts",
  "scripts/tofu/anthropic-federation-auth.test.ts",
  "scripts/tofu/anthropic-spend-limit-probe.test.ts",
  "scripts/helm/helm-delivery-publication.test.ts",
  "scripts/ci/bootstrap-selection.test.ts",
  "scripts/ci/bootstrap-maintenance.test.ts",
  "scripts/ci/bootstrap-control-plane.test.ts",
  "scripts/ci/delivery-handover.test.ts",
  "scripts/ci/delivery-handover-root.test.ts",
  "scripts/tofu/credential-handoff.test.ts",
  "scripts/tofu/adopt-application-secrets.test.ts",
  "src/talos/catalog-pins.test.ts",
  "src/talos/machine-config.test.ts",
  "src/talos/promotion-sandbox.test.ts",
  "scripts/homelab-build-inputs.test.ts",
  "scripts/openai-key-limits.test.ts",
  "scripts/minecraft/capture-resources.test.ts",
  "scripts/tofu/application-secrets.integration.test.ts",
  "scripts/network-policy/policies.test.ts",
  "scripts/network-policy/break-glass.test.ts",
  "scripts/network-policy/namespace-urls.test.ts",
  "scripts/network-policy/namespace-checks.test.ts",
  "scripts/network-policy/check-namespace.test.ts",
  "scripts/network-policy/open-namespace.test.ts",
  "scripts/network-policy/restart-plan.test.ts",
  "scripts/check-docker-images.test.ts",
  "scripts/check-kube-linter.test.ts",
  "scripts/restore-verification/verify-attachments.test.ts",
  "scripts/restore-verification/scout-recovery.test.ts",
  "scripts/velero/backup-review.test.ts",
  "scripts/seaweedfs/site-recovery.test.ts",
  "scripts/seaweedfs/crypt-v2-preflight.test.ts",
] as const;

async function assertCdk8sTestCiGroups(): Promise<void> {
  const cdk8sTurbo = z
    .object({
      tasks: z.record(
        z.string(),
        z.object({
          dependsOn: z.array(z.string()).optional(),
          env: z.array(z.string()).optional(),
          inputs: z.array(z.string()).optional(),
        }),
      ),
    })
    .parse(
      Bun.JSONC.parse(
        await Bun.file(
          path.join(repositoryRoot, "packages/homelab/src/cdk8s/turbo.json"),
        ).text(),
      ),
    );
  const groups = cdk8sTurbo.tasks["test:ci"]?.dependsOn ?? [];
  expect(groups.length).toBeGreaterThanOrEqual(3);
  for (const groupTask of groups) {
    expect(groupTask).toMatch(/^test:ci:/u);
    expect(cdk8sTurbo.tasks[groupTask]?.dependsOn).toEqual([
      "build",
      "^build:library",
      "generate",
    ]);
    expect(cdk8sTurbo.tasks[groupTask]?.env).toContain("NODE_ENV");
    expect(cdk8sTurbo.tasks[groupTask]?.inputs?.length).toBeGreaterThan(0);
  }
}

describe("CI reporting manifest", () => {
  test("covers every declared test script without placeholder passes", async () => {
    const manifest = await loadTestManifest(repositoryRoot);
    const manifestSchemaDoc = z
      .object({
        required: z.array(z.string()),
        properties: z.object({
          $schema: z.object({ const: z.string() }),
        }),
      })
      .parse(
        await Bun.file(
          path.join(import.meta.dir, "..", "ci-test-manifest.schema.json"),
        ).json(),
      );
    expect(manifestSchemaDoc.required).toContain("$schema");
    expect(manifestSchemaDoc.properties.$schema.const).toBe(manifest.$schema);
    const rootPackage = RootPackageSchema.parse(
      await Bun.file(path.join(repositoryRoot, "package.json")).json(),
    );
    const workspaceDirectories = rootPackage.workspaces;
    const declaredDirectories = new Set(
      manifest.workspaces.map((entry) => entry.directory),
    );
    const noTestDirectories = new Set(
      manifest.testlessWorkspaces.map((entry) => entry.directory),
    );
    const separateTestDirectories = new Set(
      manifest.separateTests.map((entry) => entry.directory),
    );
    const webring = manifest.workspaces.find(
      (entry) => entry.directory === "packages/webring",
    );
    const homelab = manifest.workspaces.find(
      (entry) => entry.directory === "packages/homelab",
    );
    const temporal = manifest.workspaces.find(
      (entry) => entry.directory === "packages/temporal",
    );
    const scoutTemporal = manifest.workspaces.find(
      (entry) => entry.directory === "packages/scout-for-lol/packages/temporal",
    );

    expect(declaredDirectories.size).toBe(manifest.workspaces.length);
    expect(noTestDirectories.size).toBe(manifest.testlessWorkspaces.length);
    expect(separateTestDirectories.size).toBe(manifest.separateTests.length);
    expect(
      [
        ...declaredDirectories,
        ...noTestDirectories,
        ...separateTestDirectories,
      ].sort(),
    ).toEqual([...workspaceDirectories].sort());
    expect(webring?.steps).toEqual([
      {
        runner: "command",
        name: "typedoc",
        command: ["bun", "run", "typedoc"],
      },
      { runner: "vitest", args: ["src/"] },
    ]);
    expect(homelab?.steps).toEqual([
      {
        runner: "command",
        name: "git-recovery-python",
        command: [
          "python3",
          "../../scripts/ci/junit/python-unittest-junit.py",
          "--start-directory",
          "scripts/git-recovery",
          "--suite-name",
          "git-recovery",
        ],
      },
      {
        runner: "vitest",
        args: [...HOMELAB_VITEST_ARGS],
      },
    ]);
    // Three parallel Temporal workflow groups share CI; media retention is extended-only.
    const temporalRuntimeReason =
      "The Temporal SDK worker requires authentic Node worker_threads, VM, promise hooks, and native worker support; Bun 1.4 exits the workflow thread with code 1.";
    expect(
      temporal?.steps.filter(
        (step) =>
          step.runner === "vitest" &&
          step.name?.startsWith("workflows-") === true &&
          step.tier !== "extended",
      ),
    ).toEqual([
      {
        runner: "vitest",
        name: "workflows-media",
        group: "workflows-media",
        runtime: "node",
        runtimeReason: temporalRuntimeReason,
        args: [
          "src/workflows/media/",
          "src/workflows/ha/",
          "src/workflows/maintenance/",
          "src/workflows/photon/",
          "--exclude",
          "src/workflows/media/retention.test.ts",
        ],
      },
      {
        runner: "vitest",
        name: "workflows-delivery-ci",
        group: "workflows-delivery-ci",
        runtime: "node",
        runtimeReason: temporalRuntimeReason,
        args: ["src/workflows/delivery", "src/workflows/ci/"],
      },
      {
        runner: "vitest",
        name: "workflows-core",
        group: "workflows-core",
        runtime: "node",
        runtimeReason: temporalRuntimeReason,
        args: [
          "src/workflows",
          "--exclude",
          "src/workflows/media/**",
          "--exclude",
          "src/workflows/ha/**",
          "--exclude",
          "src/workflows/maintenance/**",
          "--exclude",
          "src/workflows/photon/**",
          "--exclude",
          "src/workflows/delivery/**",
          "--exclude",
          "src/workflows/delivery*.test.ts",
          "--exclude",
          "src/workflows/ci/**",
        ],
      },
    ]);
    expect(temporal?.steps.at(-1)).toEqual({
      runner: "vitest",
      name: "workflows-retention",
      group: "runtime",
      tier: "extended",
      runtime: "node",
      runtimeReason: temporalRuntimeReason,
      args: ["src/workflows/media/retention.test.ts"],
    });
    expect(scoutTemporal?.steps.at(-1)).toEqual({
      runner: "vitest",
      name: "workflows",
      runtime: "node",
      runtimeReason:
        "The Temporal SDK worker requires authentic Node worker_threads, VM, promise hooks, and native worker support; Bun 1.4 exits the workflow thread with code 1.",
      args: ["src/workflows"],
    });
    for (const directory of workspaceDirectories) {
      const packageJsonPath = path.join(
        repositoryRoot,
        directory,
        "package.json",
      );
      const packageJson = WorkspacePackageSchema.parse(
        await Bun.file(packageJsonPath).json(),
      );
      const scripts = packageJson.scripts ?? {};
      if (typeof scripts["test"] === "string") {
        expect(declaredDirectories.has(directory)).toBe(true);
      }
      if (declaredDirectories.has(directory)) {
        const manifestEntry = manifest.workspaces.find(
          (entry) => entry.directory === directory,
        );
        if (manifestEntry === undefined) {
          throw new Error(`Missing manifest entry for ${directory}`);
        }
        const relativeRunner = path
          .relative(directory, "scripts/ci/run-ci-test.ts")
          .split(path.sep)
          .join("/");
        expectTestCiScripts(scripts, manifestEntry.steps, relativeRunner);
        await expectTransitTierTasks(directory, manifestEntry.steps);
        expect(scripts["test:report"]).toBeUndefined();
      }
      if (noTestDirectories.has(directory)) {
        expect(
          Object.keys(scripts).filter(
            (name) => name === "test" || name.startsWith("test:"),
          ),
        ).toEqual([]);
      }
    }
  });
});

describe("CI test caching and build dependencies", () => {
  test("keeps script coverage cached and serializes CDK8s test reports after build", async () => {
    const { tasks } = await readRootTurbo();
    const coverage = tasks["//#script-coverage"];
    expect(coverage?.["cache"]).not.toBe(false);
    expect(coverage?.inputs?.length).toBeGreaterThan(0);
    // The covered tests load both packages through their built entry points.
    expect(coverage?.dependsOn).toEqual([
      "//#check-script-migrations",
      "@shepherdjerred/llm-models#build",
      "@shepherdjerred/oxlint-config#build",
    ]);

    // Dependencies without a separate library target still build before CDK8s tests.
    expect(tasks["build:library"]?.dependsOn).toEqual(["build"]);
    await assertCdk8sTestCiGroups();
  });

  test("test:ci preserves package-specific test hashing inputs", async () => {
    const tsMcDocs = await Bun.file(
      path.join(repositoryRoot, "packages/ts-mc-docs/turbo.json"),
    ).text();
    expect(tsMcDocs).toContain(
      '"test:ci": {\n      "inputs": [\n        "$TURBO_EXTENDS$",\n        "$TURBO_ROOT$/packages/version-catalog/src/catalog.json"\n      ]\n    }',
    );
  });
});

describe("scout backend CI test groups", () => {
  test("scout backend test groups pass the PostgreSQL location through unhashed", async () => {
    // DATABASE_URL and SCOUT_PG_PORT only locate the shared PostgreSQL server
    // and label the unbound singleton stub; the suites clone their own
    // databases, so no value changes a result and none may enter a hash.
    const BackendTurboSchema = z.object({
      tasks: z.record(
        z.string(),
        z
          .object({
            env: z.array(z.string()).optional(),
            passThroughEnv: z.array(z.string()).optional(),
          })
          .loose(),
      ),
    });
    const turbo = BackendTurboSchema.parse(
      Bun.JSONC.parse(
        await Bun.file(
          path.join(
            repositoryRoot,
            "packages/scout-for-lol/packages/backend/turbo.json",
          ),
        ).text(),
      ),
    );
    for (const task of [
      "test:ci:free-1",
      "test:ci:free-2",
      "test:ci:db",
      "test:extended:db",
    ]) {
      expect(turbo.tasks[task]?.env, task).toBeUndefined();
      expect(turbo.tasks[task]?.passThroughEnv, task).toEqual(
        expect.arrayContaining([
          "MISE_DATA_DIR",
          "DATABASE_URL",
          "SCOUT_PG_PORT",
        ]),
      );
    }
    expect(turbo.tasks["test:ci"]?.env).toBeUndefined();
  });
});

const RootTurboSchema = z.object({
  globalDependencies: z.array(z.string()),
  globalPassThroughEnv: z.array(z.string()),
  tasks: z.record(
    z.string(),
    z
      .object({
        dependsOn: z.array(z.string()).optional(),
        inputs: z.array(z.string()).optional(),
      })
      .loose(),
  ),
});

async function readRootTurbo() {
  return RootTurboSchema.parse(
    Bun.JSONC.parse(
      await Bun.file(path.join(repositoryRoot, "turbo.json")).text(),
    ),
  );
}

const runnerInputs = [
  "$TURBO_ROOT$/scripts/ci/ci-reporting.ts",
  "$TURBO_ROOT$/scripts/ci/test-manifest-schema.ts",
  "$TURBO_ROOT$/scripts/ci/run-ci-test.ts",
  "$TURBO_ROOT$/scripts/ci/gradle-junit.ts",
  "$TURBO_ROOT$/scripts/ci/mstest-configuration.ts",
];

describe("test:ci runner inputs", () => {
  test("hashes the shared runner into test:ci rather than every task", async () => {
    const root = await readRootTurbo();
    expect(root.tasks["test:ci"]?.inputs).toEqual(
      expect.arrayContaining(["$TURBO_DEFAULT$", ...runnerInputs]),
    );
    for (const input of runnerInputs) {
      expect(root.globalDependencies).not.toContain(
        input.replace("$TURBO_ROOT$/", ""),
      );
    }
    // Each workspace hashes its own ci-tests.json, never every workspace's.
    expect(root.tasks["test:ci"]?.inputs).not.toContain(
      "$TURBO_ROOT$/scripts/ci-test-manifest.json",
    );
    // The shared Vitest config re-runs tests, not every build and lint.
    expect(root.globalDependencies).not.toContain("vitest.config.ts");
    for (const task of ["test", "test:ci"]) {
      expect(root.tasks[task]?.inputs).toEqual(
        expect.arrayContaining(["$TURBO_ROOT$/vitest.config.ts"]),
      );
    }
  });

  test("keeps test files out of build and generate hashes but in the test tasks", async () => {
    const root = await readRootTurbo();
    // A test-only edit must not rehash every dependent's ^build / ^generate
    // (no source file imports a test file), while the test tasks themselves
    // keep the full default inputs so the edit still reruns them.
    const testFileNegations = [
      "!**/*.test.ts",
      "!**/*.test.tsx",
      "!**/*.spec.ts",
      "!**/*.spec.tsx",
    ];
    for (const task of ["build", "generate"]) {
      expect(root.tasks[task]?.inputs, task).toEqual(
        expect.arrayContaining(["$TURBO_DEFAULT$", ...testFileNegations]),
      );
    }
    for (const task of ["test", "test:ci"]) {
      for (const negation of testFileNegations) {
        expect(root.tasks[task]?.inputs, task).not.toContain(negation);
      }
    }
  });

  test("defines the extended tier as an uncached task and orders tests after ^generate", async () => {
    const root = await readRootTurbo();
    // The extended tier is uncached: its point is executing suites against
    // servers Turbo cannot hash, and PR verify never requests it.
    const ExtendedTaskSchema = z.object({
      cache: z.literal(false),
      dependsOn: z.array(z.string()),
    });
    const extended = ExtendedTaskSchema.parse(root.tasks["test:extended"]);
    expect(extended.dependsOn).toEqual(
      expect.arrayContaining(["^build", "^generate", "generate"]),
    );
    for (const task of ["test", "test:ci", "test:extended", "lint"]) {
      expect(root.tasks[task]?.dependsOn, task).toEqual(
        expect.arrayContaining(["^build", "^generate", "generate"]),
      );
    }
    expect(root.tasks["test:extended"]?.inputs).toBeUndefined();
    expect(root.globalPassThroughEnv).toEqual(
      expect.arrayContaining([
        "LOCAL_TEST_PG_PORT",
        "LOCAL_TEST_PG_USER",
        "POSTGRES_BIN_DIR",
        "SCOUT_PG_PORT",
        "TEST_POSTGRES_DATA_ROOT",
      ]),
    );
  });

  test("keeps CI's isolated .NET SDK visible to strict Turbo tasks", async () => {
    const root = await readRootTurbo();
    expect(root.globalPassThroughEnv).toContain("MISE_DOTNET_ISOLATED");
  });

  test("package overrides keep the shared runner inputs", async () => {
    // A package override replaces the root inputs unless it extends them.
    const PackageTurboSchema = z.object({
      tasks: z
        .record(
          z.string(),
          z.object({ inputs: z.array(z.string()).optional() }).loose(),
        )
        .optional(),
    });
    const manifest = await loadTestManifest(repositoryRoot);
    for (const { directory } of manifest.workspaces) {
      const turboFile = Bun.file(
        path.join(repositoryRoot, directory, "turbo.json"),
      );
      if (!(await turboFile.exists())) continue;
      const config = PackageTurboSchema.parse(
        Bun.JSONC.parse(await turboFile.text()),
      );
      for (const [task, definition] of Object.entries(config.tasks ?? {})) {
        if (task !== "test:ci" && !task.startsWith("test:ci:")) continue;
        const inputs = definition.inputs;
        if (inputs === undefined || inputs[0] === "$TURBO_EXTENDS$") continue;
        expect(inputs, `${directory}#${task}`).toEqual(
          expect.arrayContaining(runnerInputs),
        );
        expect(
          inputs.includes("$TURBO_DEFAULT$") ||
            inputs.includes("ci-tests.json"),
          `${directory}#${task} must hash its own ci-tests.json`,
        ).toBe(true);
      }
    }
  });

  test("workspace test, typecheck, and lint scripts rely on Turbo task edges instead of chaining bun run build", async () => {
    const rootPackage = RootPackageSchema.parse(
      await Bun.file(path.join(repositoryRoot, "package.json")).json(),
    );
    const chainedBuildPattern = /(?:^|[;&|]\s*)bun\s+run\s+build\s*&&/u;
    for (const directory of rootPackage.workspaces) {
      const packageJson = WorkspacePackageSchema.parse(
        await Bun.file(
          path.join(repositoryRoot, directory, "package.json"),
        ).json(),
      );
      for (const task of ["test", "test:ci", "typecheck", "lint"]) {
        const command = packageJson.scripts?.[task];
        if (command === undefined) continue;
        expect(
          chainedBuildPattern.test(command),
          `${directory}#${task} must declare dependsOn: ["$TURBO_EXTENDS$", "build"] in turbo.json instead of racing concurrent builds via "${command}"`,
        ).toBe(false);
      }
    }
  });
});

describe("runSelectedTestSteps", () => {
  test("caps temporal integration workers to 1 in extended tier", async () => {
    const manifest = await loadTestManifest(repositoryRoot);
    const temporal = manifest.workspaces.find(
      (entry) => entry.directory === "packages/temporal",
    );
    expect(temporal?.steps.find((step) => step.name === "integration")).toEqual(
      {
        runner: "vitest",
        name: "integration",
        group: "runtime",
        tier: "extended",
        args: ["--dir", "src", ".integration.test.ts", "--maxWorkers=1"],
      },
    );
  });

  test("continues running remaining test steps after a runner failure and aggregates exit status", async () => {
    const executed: string[] = [];
    const logged: string[] = [];
    const reportDir = path.join(
      repositoryRoot,
      ".ci-reports",
      `agg-${process.pid.toString()}`,
    );
    await Bun.$`mkdir -p ${reportDir}`;
    try {
      const steps: readonly {
        readonly index: number;
        readonly name: string;
        readonly step: TestStep;
      }[] = [
        {
          index: 0,
          name: "ha-schema",
          step: {
            runner: "command",
            name: "ha-schema",
            tier: "shared",
            command: ["true"],
          },
        },
        {
          index: 1,
          name: "integration",
          step: {
            runner: "vitest",
            name: "integration",
            tier: "extended",
            args: ["--dir", "src", ".integration.test.ts"],
          },
        },
        {
          index: 2,
          name: "workflows",
          step: {
            runner: "vitest",
            name: "workflows",
            tier: "extended",
            args: ["src/workflows"],
          },
        },
      ];
      const exitCode = await runSelectedTestSteps({
        packageName: "@shepherdjerred/temporal",
        tier: "extended",
        steps,
        logError: (message, ...args) => {
          logged.push([message, ...args.map(String)].join(" "));
        },
        executeStep: async ({ name, step }) => {
          executed.push(name);
          const stepExit = name === "integration" ? 3 : 0;
          const reportPath = path.join(reportDir, `${name}.xml`);
          if (name === "workflows") {
            await Bun.write(
              reportPath,
              '<testsuite name="workflows"><testcase classname="wf" name="passes"/></testsuite>',
            );
          }
          const completed = await completeJUnitReport({
            runner: step.runner,
            reportPath,
            workspace: "@shepherdjerred/temporal",
            name,
            durationSeconds: 0.2,
            exitCode: stepExit,
          });
          return {
            exitCode: stepExit,
            reportingError: completed.reportingError,
          };
        },
      });

      expect(exitCode).toBe(3);
      expect(executed).toEqual(["ha-schema", "integration", "workflows"]);
      expect(logged).toEqual([
        "[run-ci-test] @shepherdjerred/temporal (extended): 1/3 step(s) failed (integration: exit 3)",
      ]);
      expect(
        await Bun.file(path.join(reportDir, "integration.xml")).text(),
      ).toContain('message="command exited with status 3"');
      expect(
        await Bun.file(path.join(reportDir, "workflows.xml")).text(),
      ).toContain('classname="@shepherdjerred/temporal::wf"');
    } finally {
      await Bun.$`rm -rf ${reportDir}`;
    }
  });

  test("stops immediately and reports skipped steps when a command prerequisite fails", async () => {
    const executed: string[] = [];
    const logged: string[] = [];
    const exitCode = await runSelectedTestSteps({
      packageName: "@shepherdjerred/temporal",
      tier: "extended",
      steps: [
        {
          index: 0,
          name: "media-native-tools",
          step: {
            runner: "command",
            name: "media-native-tools",
            tier: "extended",
            command: ["false"],
          },
        },
        {
          index: 1,
          name: "integration",
          step: {
            runner: "vitest",
            name: "integration",
            tier: "extended",
            args: ["src"],
          },
        },
        {
          index: 2,
          name: "workflows",
          step: {
            runner: "vitest",
            name: "workflows",
            tier: "extended",
            args: ["src/workflows"],
          },
        },
      ],
      logError: (message) => {
        logged.push(message);
      },
      executeStep: ({ name }) => {
        executed.push(name);
        return Promise.resolve({
          exitCode: name === "media-native-tools" ? 2 : 0,
        });
      },
    });

    expect(exitCode).toBe(2);
    expect(executed).toEqual(["media-native-tools"]);
    expect(logged).toEqual([
      "[run-ci-test] @shepherdjerred/temporal (extended): prerequisite step media-native-tools exited 2; skipped 2 step(s): integration, workflows",
    ]);
  });
});
