import { describe, expect, test } from "vitest";
import { parse } from "yaml";
import { selectSteps } from "#src/pipeline/select.ts";
import { emitWorkflow, wrapCommands } from "#src/pipeline/emit.ts";
import { shellQuote } from "#src/pipeline/shell/quote.ts";
import {
  buildPipelineSteps,
  credentiallessHostedAutomationSteps,
} from "#src/pipeline/steps.ts";
import { BUN_CACHE, BUN_CACHE_CONTROL } from "#src/pipeline/cache.ts";
import type { CiStep } from "#src/pipeline/model.ts";
import { LIGHT_TIER, MEDIUM_TIER } from "#src/pipeline/tiers.ts";
import { HANDOFF_KEYS } from "#src/pipeline/lanes/tofu.ts";
import {
  PAPER_SMOKE_STEP_KEY,
  stormE2eSteps,
} from "#src/pipeline/lanes/storm-e2e.ts";
import { TEST_IDENTITY, TEST_IMAGES as IMAGES } from "./identity.ts";

function step(key: string, overrides: Partial<CiStep> = {}): CiStep {
  return {
    key,
    label: key,
    image: "ghcr.io/example/ci@sha256:" + "a".repeat(64),
    commands: ["echo hi"],
    timeoutMinutes: 5,
    resources: LIGHT_TIER,
    ...overrides,
  };
}

const CONTEXT = {
  event: "pull_request",
  branch: "feature",
  defaultBranch: "main",
  changedFiles: ["packages/scout-for-lol/src/index.ts"],
};

function keysFor(changedFiles: string[], branch = "feature") {
  return selectSteps(buildPipelineSteps({ images: IMAGES, changedBase: "x" }), {
    event: branch === "main" ? "push" : "pull_request",
    branch,
    defaultBranch: "main",
    changedFiles,
  }).map((item) => item.key);
}

describe("selection", () => {
  test("keeps a step whose changed-path guard matches", () => {
    const selected = selectSteps(
      [step("scout", { changed: { include: ["packages/scout-for-lol/**"] } })],
      CONTEXT,
    );
    expect(selected.map((s) => s.key)).toEqual(["scout"]);
  });

  test("drops a step whose guard does not match", () => {
    const selected = selectSteps(
      [step("homelab", { changed: { include: ["packages/homelab/**"] } })],
      CONTEXT,
    );
    expect(selected).toEqual([]);
  });

  test("pulls in dependencies of a selected step", () => {
    const selected = selectSteps(
      [
        step("verify"),
        step("deploy", {
          dependsOn: ["verify"],
          changed: { include: ["packages/scout-for-lol/**"] },
        }),
      ],
      CONTEXT,
    );
    expect(selected.map((s) => s.key)).toEqual(["verify", "deploy"]);
  });

  /**
   * The emitted workflows carry `depends_on` and no `when`, so a dependency
   * that was filtered out would leave its dependent permanently unrunnable.
   */
  test("closes over a dependency whose own guard does not match", () => {
    const selected = selectSteps(
      [
        step("build-homelab", {
          changed: { include: ["packages/homelab/**"] },
        }),
        step("deploy", {
          dependsOn: ["build-homelab"],
          changed: { include: ["packages/scout-for-lol/**"] },
        }),
      ],
      CONTEXT,
    );
    expect(selected.map((s) => s.key)).toEqual(["build-homelab", "deploy"]);
  });

  test("runs everything when the changed-file list is empty", () => {
    const selected = selectSteps(
      [step("homelab", { changed: { include: ["packages/homelab/**"] } })],
      { ...CONTEXT, changedFiles: [] },
    );
    expect(selected.map((s) => s.key)).toEqual(["homelab"]);
  });

  test("honours exclude patterns", () => {
    const selected = selectSteps(
      [
        step("docs-only", {
          changed: { include: ["**"], exclude: ["**/*.ts"] },
        }),
      ],
      CONTEXT,
    );
    expect(selected).toEqual([]);
  });

  test("drops a default-branch-only step on a feature branch", () => {
    const selected = selectSteps(
      [step("release", { defaultBranchOnly: true })],
      CONTEXT,
    );
    expect(selected).toEqual([]);
  });

  test("keeps a default-branch-only step on a push to main", () => {
    const selected = selectSteps(
      [step("release", { defaultBranchOnly: true })],
      { ...CONTEXT, event: "push", branch: "main" },
    );
    expect(selected.map((s) => s.key)).toEqual(["release"]);
  });

  test("keeps a default-branch-only step on a manual run of main", () => {
    const selected = selectSteps(
      [step("release", { defaultBranchOnly: true })],
      { ...CONTEXT, event: "manual", branch: "main" },
    );
    expect(selected.map((s) => s.key)).toEqual(["release"]);
  });

  /**
   * The branch of a pull request IS the default branch: Woodpecker reports the
   * target branch for every pull-request event. Selecting on branch identity
   * alone therefore put the whole release chain -- infrastructure applies,
   * package publishes, ArgoCD syncs -- inside reach of any pull request
   * against main. All three pull-request shapes must be refused, including the
   * metadata one, which fires on something as ordinary as adding a label.
   */
  test.each(["pull_request", "pull_request_closed", "pull_request_metadata"])(
    "drops a default-branch-only step for %s against main",
    (event) => {
      const selected = selectSteps(
        [step("release", { defaultBranchOnly: true })],
        { ...CONTEXT, event, branch: "main" },
      );
      expect(selected).toEqual([]);
    },
  );

  /**
   * Events this model does not reason about must fail closed rather than
   * inherit "the branch looks right".
   */
  test.each(["tag", "release", "deployment", "cron"])(
    "drops a default-branch-only step for the unmodelled %s event",
    (event) => {
      const selected = selectSteps(
        [step("release", { defaultBranchOnly: true })],
        { ...CONTEXT, event, branch: "main" },
      );
      expect(selected).toEqual([]);
    },
  );

  test("rejects an unknown dependency instead of dropping the edge", () => {
    expect(() =>
      selectSteps([step("deploy", { dependsOn: ["missing"] })], CONTEXT),
    ).toThrow(/depends on unknown step missing/u);
  });

  test("rejects a dependency cycle", () => {
    expect(() =>
      selectSteps(
        [step("a", { dependsOn: ["b"] }), step("b", { dependsOn: ["a"] })],
        CONTEXT,
      ),
    ).toThrow(/dependency cycle/u);
  });

  test("rejects duplicate step keys", () => {
    expect(() => selectSteps([step("a"), step("a")], CONTEXT)).toThrow(
      /duplicate step key/u,
    );
  });
});

describe("emission", () => {
  test("allows exhaustive verify to complete from a cold cache", () => {
    const trusted = buildPipelineSteps({
      images: IMAGES,
      changedBase: "x",
    }).find((candidate) => candidate.key === "verify");
    const credentialless = credentiallessHostedAutomationSteps(IMAGES).find(
      (candidate) => candidate.key === "verify",
    );

    expect(trusted?.timeoutMinutes).toBe(60);
    expect(credentialless?.timeoutMinutes).toBe(60);
  });

  test("bounds each attempt with a timeout", () => {
    const [command] = wrapCommands(step("a", { timeoutMinutes: 3 }));
    expect(command).toContain("timeout -k 30s 180s");
  });

  test("retries wrap the timeout, not the other way round", () => {
    const [command] = wrapCommands(
      step("a", { timeoutMinutes: 2, retries: 3 }),
    );
    expect(command).toContain("seq 1 3");
    // Each attempt gets its own budget; a hung attempt cannot eat the rest.
    expect(command).toContain("timeout -k 30s 120s");
  });

  /** macOS ships no `timeout`; the host's is Homebrew coreutils' `gtimeout`. */
  test("bounds a host step with the Mac's GNU timeout", () => {
    const [command] = wrapCommands(
      step("a", { timeoutMinutes: 3, backend: "local" }),
    );
    expect(command).toMatch(/^\/opt\/homebrew\/bin\/gtimeout -k 30s 180s /u);
  });

  test("quotes commands so embedded quotes survive", () => {
    expect(shellQuote("it's fine")).toBe(String.raw`'it'\''s fine'`);
  });

  test("renders per-step pod spec, grants, and dependencies", () => {
    const yaml = emitWorkflow(
      step("verify", {
        dependsOn: ["lint"],
        secrets: [
          { secret: "ci-github-credentials", key: "TOKEN", env: "GH_TOKEN" },
        ],
        volumes: [BUN_CACHE, BUN_CACHE_CONTROL],
        concurrency: { limit: 1, group: "release" },
      }),
      TEST_IDENTITY,
    );
    const parsed: unknown = parse(yaml);
    expect(parsed).toMatchObject({
      depends_on: ["lint"],
      concurrency: { limit: 1, group: "release" },
      steps: [
        {
          name: "verify",
          volumes: [
            `${BUN_CACHE.claim}:${BUN_CACHE.path}`,
            `${BUN_CACHE_CONTROL.claim}:${BUN_CACHE_CONTROL.path}`,
          ],
          backend_options: {
            kubernetes: {
              serviceAccountName: "woodpecker-job",
              nodeSelector: { "kubernetes.io/hostname": "liskov" },
              secrets: [
                {
                  name: "ci-github-credentials",
                  key: "TOKEN",
                  target: { env: "GH_TOKEN" },
                },
              ],
            },
          },
        },
      ],
    });
  });

  test("carries ephemeral-storage bounds the node quota counts", () => {
    const parsed: unknown = parse(emitWorkflow(step("a"), TEST_IDENTITY));
    expect(parsed).toMatchObject({
      steps: [
        {
          backend_options: {
            kubernetes: {
              resources: {
                requests: {
                  "ephemeral-storage": LIGHT_TIER.ephemeralStorageRequest,
                },
                limits: {
                  "ephemeral-storage": LIGHT_TIER.ephemeralStorageLimit,
                },
              },
            },
          },
        },
      ],
    });
  });

  /**
   * Exact strings, not the exported constants: the whole point of these keys is
   * that three separate systems agree on them. The kube-state-metrics allowlist
   * and the Prometheus recording rules in packages/homelab spell the flattened
   * forms by hand, so a rename here that updated only this package's constants
   * would leave the telemetry join silently empty.
   */
  test("stamps the pod metadata CI I/O telemetry joins on", () => {
    const parsed: unknown = parse(emitWorkflow(step("verify"), TEST_IDENTITY));
    expect(parsed).toMatchObject({
      steps: [
        {
          backend_options: {
            kubernetes: {
              labels: {
                "ci.sjer.red/step-key": "verify",
                "ci.sjer.red/commit": TEST_IDENTITY.commit,
              },
              annotations: {
                "ci.sjer.red/branch": TEST_IDENTITY.branch,
                "ci.sjer.red/pipeline-url": TEST_IDENTITY.linkUrl,
              },
            },
          },
        },
      ],
    });
  });

  /** Double-filtering would strand a dependent on a skipped workflow. */
  test("emits no when clause — selection already decided", () => {
    const parsed: unknown = parse(
      emitWorkflow(step("a", { changed: { include: ["**"] } }), TEST_IDENTITY),
    );
    expect(parsed).not.toHaveProperty("when");
  });
});

/**
 * `tofu-platforms-validate` is deliberately excluded: it is a pull-request
 * lane that validates configuration shape and applies nothing, so it holds
 * no admission and no provider credentials.
 */
describe("ported lanes", () => {
  test("a lockfile change selects the scanners", () => {
    expect(keysFor(["bun.lock"])).toContain("trivy");
  });

  test("a docs-only change selects neither scanner", () => {
    const keys = keysFor(["packages/docs/wiki/src/content/docs/index.md"]);
    expect(keys).not.toContain("trivy");
    expect(keys).not.toContain("semgrep");
  });

  /**
   * A change to the generator itself must not be filtered out by any lane's
   * narrower guard — the thing deciding what runs changed.
   */
  test("a change to the generator selects every lane", () => {
    const keys = keysFor([
      "packages/woodpecker-config-extension/src/pipeline/steps.ts",
    ]);
    expect(keys).toEqual(
      expect.arrayContaining([
        "verify",
        "trivy",
        "semgrep",
        "alert-dashboard-sqlite",
      ]),
    );
  });

  test("scanners are pull-request only", () => {
    expect(keysFor(["bun.lock"], "main")).not.toContain("trivy");
  });
});

describe("Paper smoke lane", () => {
  test("pull requests never select the Paper smoke, whatever they change", () => {
    const steps = buildPipelineSteps({ images: IMAGES, changedBase: "x" });
    expect(steps.map((item) => item.key)).not.toContain(PAPER_SMOKE_STEP_KEY);
    expect(steps.map((item) => item.key)).not.toContain("paper-smoke-pr");
    for (const path of [
      "packages/the-storm/plugin/core/src/main/java/Example.java",
      "packages/the-storm/tests/e2e/boot.test.ts",
      "packages/the-storm/tests/full/modules.test.ts",
    ]) {
      for (const branch of ["feature", "main"]) {
        expect(keysFor([path], branch).join(","), path).not.toContain("paper-");
      }
    }
  });

  test("Paper smoke is a nightly-only step with no PR event or path guard", () => {
    const [smoke, e2e, full] = stormE2eSteps(IMAGES);
    expect(smoke?.key).toBe("paper-smoke-nightly");
    expect(smoke?.events).toBeUndefined();
    expect(smoke?.changed).toBeUndefined();
    expect(smoke?.allowFailure).toBeUndefined();
    expect([e2e?.key, full?.key]).toEqual([
      "paper-e2e-nightly",
      "paper-full-nightly",
    ]);
    expect(e2e?.allowFailure).toBe(true);
    expect(full?.allowFailure).toBe(true);
  });

  test("Paper smoke loads shared plugins and copies config", () => {
    const lane = PAPER_SMOKE_STEP_KEY;
    const candidate = stormE2eSteps(IMAGES).find((item) => item.key === lane);
    if (candidate === undefined) throw new Error(`missing lane ${lane}`);
    const paper = candidate.services?.find(
      (service) => service.name === "paper",
    );
    if (paper?.environment === undefined || candidate.environment === undefined)
      throw new Error(`missing Paper environment for ${lane}`);
    const dataDir = candidate.environment["STORM_E2E_DATA_DIR"];
    if (typeof dataDir !== "string")
      throw new TypeError(`missing data path for ${lane}`);
    const sharedData = candidate.environment["STORM_E2E_STORM_DATA_DIR"];
    if (typeof sharedData !== "string")
      throw new TypeError(`missing shared plugin data path for ${lane}`);
    expect(sharedData.endsWith("/TheStorm")).toBe(true);
    expect(paper.environment["EXTRA_ARGS"]).toBe(
      `--plugins ${sharedData.slice(0, -"/TheStorm".length)}`,
    );
    expect(paper.environment["RWF_RECORDING_SALT"]).toBe(
      "storm-e2e-ci-recording-salt",
    );
    expect(paper.environment["COPY_CONFIG_SRC"]).toBe(`${dataDir}/config`);
    expect(paper.environment["COPY_CONFIG_DEST"]).toBe("/data");
    expect(paper.commands?.join("\n")).toContain(
      "packages/the-storm/server/plugins.json",
    );
    expect(paper.commands?.join("\n")).toContain("export VERSION PAPER_BUILD");
    const pluginPath = candidate.environment["STORM_E2E_PLUGIN_DIR"];
    if (typeof pluginPath !== "string")
      throw new TypeError(`missing plugin path for ${lane}`);
    expect(candidate.environment["STORM_E2E_FULL"]).toBe("0");
    expect(paper.environment["FLAGS_URL"]).toBe("http://storm-brain:18081");
    expect(paper.environment["FLAGS_DEPLOYMENT"]).toBe("minecraft/tsmc");
  });

  test("Paper CI has one bounded smoke lane with a plugin-only build", () => {
    const steps = stormE2eSteps(IMAGES);
    expect(steps.map((candidate) => candidate.key)).toEqual([
      "paper-smoke-nightly",
      "paper-e2e-nightly",
      "paper-full-nightly",
    ]);
    const paperStep = steps[0];
    expect(paperStep?.concurrency).toEqual({
      limit: 1,
      group: "paper-smoke-nightly",
    });
    expect(paperStep?.timeoutMinutes).toBe(10);
    // The scripted clients outgrow the medium tier's memory request.
    expect(paperStep?.resources).toEqual({
      ...MEDIUM_TIER,
      cpuRequest: "2",
      memoryRequest: "5Gi",
    });
    expect(paperStep?.commands[0]).toBe(
      "MISE_TOOLCHAIN_SCOPE=minecraft . ci/scripts/toolchain.sh",
    );
    expect(paperStep?.commands).toHaveLength(2);
    expect(paperStep?.commands[1]).toContain(
      "run-with-diagnostics.ts paper-smoke-nightly --",
    );
    for (const command of [
      'ci/scripts/bun-install.sh --frozen-lockfile --filter "@shepherdjerred/the-storm" --filter "@shepherdjerred/root-scripts"',
      "bun --no-install run --cwd packages/the-storm build:plugin",
      "bun --no-install packages/the-storm/tests/e2e/prepare-sidecar.ts",
      "bun --no-install run --cwd packages/the-storm test:smoke",
    ]) {
      expect(paperStep?.commands[1]).toContain(command);
    }
    if (paperStep === undefined) throw new Error("Missing Paper smoke lane");
    expect(wrapCommands(paperStep)[0]).toMatch(
      /^timeout -k 30s 600s bash -euo pipefail -c /u,
    );
  });

  test("Paper smoke uses the pinned Paper image and service-host addressing", () => {
    const paperStep = stormE2eSteps(IMAGES)[0];
    expect(paperStep?.services?.[0]?.image).toMatch(/@sha256:[a-f0-9]{64}$/u);
    expect(paperStep?.environment?.["STORM_E2E_HOST"]).toBe("paper");
    expect(paperStep?.environment?.["STORM_E2E_RCON_HOST"]).toBe("paper");
  });

  test("Paper loads the shared plugin tree and copies Bukkit configuration", () => {
    const paperStep = stormE2eSteps(IMAGES)[0];
    const paperService = paperStep?.services?.find(
      (service) => service.name === "paper",
    );
    const dataDir = paperStep?.environment?.["STORM_E2E_DATA_DIR"];
    if (dataDir === undefined)
      throw new Error("Paper data directory is required");
    expect(paperService?.environment?.["EXTRA_ARGS"]).toContain(
      "--plugins /woodpecker/src/",
    );
    expect(paperService?.environment?.["COPY_CONFIG_SRC"]).toBe(
      `${dataDir}/config`,
    );
    expect(paperService?.environment?.["COPY_CONFIG_DEST"]).toBe("/data");
  });

  test("Paper smoke connects its fake brain through the service network", () => {
    const paperStep = stormE2eSteps(IMAGES)[0];
    expect(paperStep?.environment?.["STORM_E2E_BRAIN_HOST"]).toBe(
      "storm-brain",
    );
    expect(paperStep?.services?.map(({ name }) => name)).toEqual([
      "paper",
      "storm-brain",
    ]);
    const paperService = paperStep?.services?.find(
      (service) => service.name === "paper",
    );
    expect(paperService?.environment?.["STORM_BRAIN_BEARER_TOKEN"]).toBe(
      paperStep?.environment?.["STORM_E2E_BRAIN_TOKEN"],
    );
  });
});

describe("selected lane contracts", () => {
  test("Semgrep fetches PR and target history before resolving its merge base", () => {
    const semgrep = buildPipelineSteps({
      images: IMAGES,
      changedBase: "x",
    }).find((candidate) => candidate.key === "semgrep");
    expect(semgrep?.commands.slice(1, 5)).toEqual([
      "git config gc.auto 0",
      "git config maintenance.auto false",
      'git fetch --no-tags --depth=100 origin "$(git rev-parse HEAD)" +main:refs/remotes/origin/main',
      "if ! base=$(git merge-base origin/main HEAD); then",
    ]);
    // A filtered fetch would make the golden-clone workspace a partial clone
    // and rewrite its whole checkout into a new pack.
    expect(semgrep?.commands.join("\n")).not.toContain("--filter");
  });

  /**
   * Selection happens before generation, so one step covers both PR and main
   * events.
   */
  test("the resume lane is one step covering both events", () => {
    expect(keysFor(["packages/resume/resume.tex"])).toContain("resume-build");
    expect(keysFor(["packages/resume/resume.tex"], "main")).toContain(
      "resume-build",
    );
    const steps = buildPipelineSteps({ images: IMAGES, changedBase: "x" });
    expect(steps.filter((s) => s.key.startsWith("resume"))).toHaveLength(1);
    const resume = steps.find((s) => s.key === "resume-build");
    // TeX Live compiles without grants or a runtime toolchain bootstrap; the
    // toolchain image publishes the PDF from the shared checkout.
    expect(resume?.image).toBe(IMAGES.catalog["texlive/texlive"]);
    expect(resume?.secrets ?? []).toEqual([]);
    expect(resume?.commands.join("\n")).not.toContain("toolchain.sh");
    const publish = resume?.orderedSteps?.[0];
    expect(publish?.image).toBe(IMAGES.base);
    expect(publish?.commands).toContain(
      "bun --no-install scripts/ci/ci-artifact.ts put resume-pdf",
    );
    expect(publish?.secrets?.map((secret) => secret.key)).toEqual(
      expect.arrayContaining(HANDOFF_KEYS.map((secret) => secret.key)),
    );
  });

  test("offline infrastructure validation is pull-request only", () => {
    const keys = keysFor(["packages/homelab/src/tofu/seaweedfs/main.tf.json"]);
    expect(keys).toContain("tofu-validate");
    const steps = buildPipelineSteps({ images: IMAGES, changedBase: "x" });
    expect(
      steps.find((s) => s.key === "tofu-validate")?.dependsOn,
    ).toBeUndefined();
    expect(
      keysFor(["packages/homelab/src/tofu/seaweedfs/main.tf.json"], "main"),
    ).not.toContain("tofu-validate");
  });

  test("the CDK Terrain app selects validation, which checks the synthesis is current", () => {
    expect(keysFor(["packages/homelab-cdktn/src/stacks/github.ts"])).toContain(
      "tofu-validate",
    );
    const steps = buildPipelineSteps({ images: IMAGES, changedBase: "x" });
    const validateStep = steps.find((s) => s.key === "tofu-validate");
    const commands = validateStep?.commands ?? [];
    const generate = commands.indexOf(
      "bun --no-install run --cwd packages/homelab-cdktn generate",
    );
    const check = commands.indexOf(
      "bun --no-install run --cwd packages/homelab-cdktn build",
    );
    const mktempCache = commands.findIndex((command) =>
      command.includes("tofu-plugin-cache.XXXXXXXX"),
    );
    const exportCache = commands.findIndex((command) =>
      command.includes("TOFU_VALIDATION_PLUGIN_CACHE_DIR"),
    );
    expect(generate).toBeGreaterThan(-1);
    expect(check).toBeGreaterThan(generate);
    // Binding generation must complete before the per-run validation plugin cache is exported.
    expect(mktempCache).toBeGreaterThan(check);
    expect(exportCache).toBeGreaterThan(mktempCache);
    expect(commands.join("\n")).toContain(
      "trap 'rm -rf \"$plugin_cache\"' EXIT",
    );
    expect(commands.join("\n")).not.toContain("flock");
    expect(
      (validateStep?.volumes ?? []).map((volume) => volume.claim),
    ).not.toContain("woodpecker-tofu-plugin-cache");
  });

  test("every OpenTofu stack directory in the checkout is validated, including the locally built provider's", () => {
    // A stack is its committed synthesis (main.tf.json); discovering from the
    // checked-out tree avoids deploy-order deadlocks when PRs add or retire a stack.
    const stacks = [
      ...new Bun.Glob("*/main.tf.json").scanSync({
        cwd: `${import.meta.dir}/../../homelab/src/tofu`,
      }),
    ].map((file) => file.replace(/\/[^/]+$/u, ""));
    expect(stacks.length).toBeGreaterThan(0);
    expect(stacks).toContain("asuswrt");
    const steps = buildPipelineSteps({ images: IMAGES, changedBase: "x" });
    const script =
      steps.find((s) => s.key === "tofu-validate")?.commands.join("\n") ?? "";
    expect(script).toContain(
      "for tf in packages/homelab/src/tofu/*/main.tf.json; do",
    );
    expect(script).toContain(
      'bun --no-install packages/homelab/scripts/tofu/tofu-stack.ts "$stack" validate',
    );
    expect(
      keysFor(["packages/terraform-provider-asuswrt/internal/provider.go"]),
    ).toContain("tofu-validate");
  });

  test("configuration validation receives no provider or remote-state authority", () => {
    const steps = buildPipelineSteps({ images: IMAGES, changedBase: "x" });
    const envs = (key: string) =>
      (steps.find((s) => s.key === key)?.secrets ?? []).map((g) => g.env);
    expect(envs("tofu-validate")).toEqual(["GITHUB_DOWNLOAD_TOKEN"]);
    expect(
      steps.find((s) => s.key === "tofu-validate")?.commands.join("\n"),
    ).toContain('"$stack" validate');
  });
});

describe("browser workflow selection", () => {
  test("playwright can start alongside verify and uses the browser image", () => {
    const steps = buildPipelineSteps({ images: IMAGES, changedBase: "x" });
    const playwright = steps.find((s) => s.key === "playwright-e2e");
    const apps = steps.find((s) => s.key === "playwright-apps-e2e");
    const media = steps.find((s) => s.key === "playwright-media-e2e");
    if (playwright === undefined || apps === undefined || media === undefined)
      throw new Error("All three browser workflows are required");
    expect(playwright?.dependsOn).toBeUndefined();
    expect(playwright?.image).toBe(IMAGES.playwright);
    expect(apps.dependsOn).toBeUndefined();
    expect(apps.image).toBe(IMAGES.playwright);
    expect(apps.timeoutMinutes).toBe(playwright.timeoutMinutes);
    expect(apps.commands.join("\n")).toContain("--partition apps");
    expect(media.dependsOn).toBeUndefined();
    expect(media.image).toBe(IMAGES.playwright);
    expect(media.timeoutMinutes).toBe(playwright.timeoutMinutes);
    expect(media.commands.join("\n")).toContain("--partition media");
    expect(playwright.commands.join("\n")).toContain("--partition primary");
    for (const archive of ["sjer-red-dist", "wiki-dist"]) {
      expect(playwright.commands.join("\n")).toContain(
        `ci-artifact.ts put ${archive}`,
      );
      expect(apps.commands.join("\n")).not.toContain(
        `ci-artifact.ts put ${archive}`,
      );
      expect(media.commands.join("\n")).not.toContain(
        `ci-artifact.ts put ${archive}`,
      );
    }
    expect(playwright?.environment?.["CI_PLAYWRIGHT_IMAGE"]).toBe(
      IMAGES.playwright,
    );
    // Browser suites run on the default branch only; agents run the affected
    // projects locally (`bun run e2e:affected`) before marking a PR ready.
    expect(playwright?.defaultBranchOnly).toBe(true);
    const pr = keysFor(["packages/sjer.red/src/pages/index.astro"]);
    expect(pr).toContain("verify");
    expect(pr).not.toContain("playwright-e2e");
    expect(pr).not.toContain("playwright-apps-e2e");
    expect(pr).not.toContain("playwright-media-e2e");
    const main = keysFor(["packages/sjer.red/src/pages/index.astro"], "main");
    expect(main).toEqual(
      expect.arrayContaining([
        "verify",
        "playwright-e2e",
        "playwright-apps-e2e",
        "playwright-media-e2e",
        "sites",
      ]),
    );
    // sites ships the bundles playwright-e2e publishes.
    expect(steps.find((s) => s.key === "sites")?.dependsOn).toEqual(
      expect.arrayContaining([
        "playwright-e2e",
        "playwright-apps-e2e",
        "playwright-media-e2e",
      ]),
    );
    for (const files of [
      ["packages/media/playwright.config.ts"],
      ["bun.lock"],
      [],
    ])
      expect(keysFor(files, "main")).toEqual(
        expect.arrayContaining([
          "playwright-e2e",
          "playwright-apps-e2e",
          "playwright-media-e2e",
          "sites",
        ]),
      );
  });

  test("a ci-playwright promotion PR still runs the browser lane before it auto-merges", () => {
    // The files ciImagePromotionFiles("ci-playwright") writes
    // (ci/scripts/images/update-ci-image-pin-core.ts).
    const promotion = [
      "ci/ci-playwright/DIGEST",
      "ci/ci-playwright/STATE.json",
      "ci/ci-playwright/PACKAGE_VERSION",
      "packages/sjer.red/package.json",
      "packages/alert-dashboard/package.json",
      "bun.lock",
    ];
    expect(keysFor(promotion)).toContain("playwright-e2e");
    expect(keysFor(promotion)).not.toContain("playwright-apps-e2e");
    expect(keysFor(promotion)).not.toContain("playwright-media-e2e");
    // The digest and state files alone are enough: every promotion rewrites them.
    expect(keysFor(["ci/ci-playwright/DIGEST"])).toContain("playwright-e2e");
    // Main selects it as before.
    expect(keysFor(promotion, "main")).toContain("playwright-e2e");
  });

  test("an ordinary lockfile or root manifest PR does not bring the browser lane back", () => {
    for (const files of [
      ["bun.lock"],
      ["package.json"],
      ["bun.lock", "package.json", "packages/sjer.red/package.json"],
      ["ci/ci-image/DIGEST"],
    ])
      expect(keysFor(files), files.join(",")).not.toContain("playwright-e2e");
    // An unknown changed-file list fails open for ordinary lanes, never for
    // the exception.
    expect(keysFor([])).not.toContain("playwright-e2e");
  });
});

describe("independent lane contracts", () => {
  test("tofu validate lanes carry no provider credentials", () => {
    const steps = buildPipelineSteps({ images: IMAGES, changedBase: "x" });
    const envs = (
      steps.find((s) => s.key === "tofu-validate")?.secrets ?? []
    ).map((g) => g.env);
    expect(envs).toEqual(["GITHUB_DOWNLOAD_TOKEN"]);
  });

  test("alert dashboard runs for its own package", () => {
    expect(keysFor(["packages/alert-dashboard/src/db.ts"])).toContain(
      "alert-dashboard-sqlite",
    );
  });

  /** Findings must exit 0; a crashed scanner must still propagate. */
  test("scanner commands distinguish findings from a crash", () => {
    const steps = buildPipelineSteps({ images: IMAGES, changedBase: "x" });
    const trivy = steps.find((s) => s.key === "trivy");
    const joined = trivy?.commands.join("\n") ?? "";
    expect(joined).toContain("-eq 7");
    expect(joined).toContain("exit 0");
    expect(joined).toContain('exit "$trivy_status"');
    expect(trivy?.allowFailure).toBeUndefined();
  });
});

test("a shared checkout selector change selects Playwright on main only", () => {
  const steps = buildPipelineSteps({ images: IMAGES, changedBase: "x" });
  for (const path of [
    "ci/scripts/migration-core.ts",
    "ci/scripts/selectors/ci-changed.ts",
    "ci/scripts/selectors/ensure-ancestor.ts",
  ]) {
    const select = (event: string, branch: string) =>
      selectSteps(steps, {
        event,
        branch,
        defaultBranch: "main",
        changedFiles: [path],
      }).map((item) => item.key);
    expect(select("push", "main"), path).toContain("playwright-e2e");
    expect(select("pull_request", "feature"), path).not.toContain(
      "playwright-e2e",
    );
  }
});
