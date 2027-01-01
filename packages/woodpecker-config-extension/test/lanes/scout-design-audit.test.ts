import { describe, expect, test } from "vitest";
import { completionStep } from "#src/pipeline/completion.ts";
import { buildPipelineSteps } from "#src/pipeline/steps.ts";
import { selectSteps } from "#src/pipeline/select.ts";
import {
  SCOUT_DESIGN_AUDIT_NIGHTLY_KEY,
  balanceTrainAudits,
  scoutDesignAuditNightlyStep,
  scoutDesignAuditPullRequestSteps,
} from "#src/pipeline/lanes/scout-design-audit.ts";
import { BROWSER_TIER, TURBO_VERIFY_LEAF_TIER } from "#src/pipeline/tiers.ts";
import { TEST_IMAGES } from "#test-identity";

const SCOUT = "packages/scout-for-lol/packages";

function auditKeys(changedFiles: string[], event = "pull_request") {
  return selectSteps(
    buildPipelineSteps({ images: TEST_IMAGES, changedBase: "x" }),
    {
      event,
      branch: event === "push" ? "main" : "feature",
      defaultBranch: "main",
      changedFiles,
    },
  )
    .map((step) => step.key)
    .filter((key) => key.startsWith("scout-design-audit"));
}

describe("pull-request design audit", () => {
  const steps = scoutDesignAuditPullRequestSteps(TEST_IMAGES);

  test("is one workflow per light surface and two shards for app in the pinned browser image", () => {
    expect(steps.map((step) => step.key)).toEqual([
      "scout-design-audit-public",
      "scout-design-audit-docs",
      "scout-design-audit-app-1",
      "scout-design-audit-app-2",
    ]);
    for (const step of steps) {
      expect(step.image).toBe(TEST_IMAGES.playwright);
      expect(step.events).toEqual(["pull_request"]);
      expect(step.defaultBranchOnly).toBeUndefined();
      expect(step.resources).toEqual({
        ...BROWSER_TIER,
        cpuRequest: step.key.startsWith("scout-design-audit-app-")
          ? "1750m"
          : "1500m",
      });
      expect(step.dependsOn).toBeUndefined();
      expect(step.timeoutMinutes).toBeLessThanOrEqual(45);
    }
  });

  test("checks only that surface's golden routes without touching goldens", () => {
    for (const step of steps) {
      const match = /^scout-design-audit-(public|docs|app)(?:-(\d+))?$/u.exec(
        step.key,
      );
      const surface = match?.[1];
      const shard = match?.[2];
      const prepare = step.commands.find((command) =>
        command.includes("/scripts/prepare-ci.ts"),
      );
      expect(prepare).toContain(
        `SCOUT_DESIGN_AUDIT_SURFACES=${surface ?? ""} `,
      );
      const audit = step.commands.find((command) =>
        command.includes("test:e2e:ci"),
      );
      expect(audit).toContain(`SCOUT_DESIGN_AUDIT_SURFACES=${surface ?? ""} `);
      expect(audit).toContain("SCOUT_DESIGN_AUDIT_GOLDEN_ONLY=true");
      if (shard === undefined) {
        expect(audit).toContain("SCOUT_DESIGN_AUDIT_SHARD_COUNT=1");
        expect(audit).not.toContain("SCOUT_DESIGN_AUDIT_SHARDS=");
      } else {
        expect(audit).toContain("SCOUT_DESIGN_AUDIT_SHARD_COUNT=2");
        expect(audit).toContain(`SCOUT_DESIGN_AUDIT_SHARDS=${shard}-${shard}`);
      }
      expect(audit).toContain("SCOUT_DESIGN_AUDIT_PROJECTS=");
      expect(audit).toContain("chromium-desktop,chromium-mobile");
      expect(step.commands).toContain(
        "export CI=true SCOUT_DESIGN_AUDIT_UPDATE_GOLDENS=",
      );
      expect(step.commands.join("\n")).not.toContain("update-snapshots");
    }
  });

  test("builds the workspaces the boot imports before it starts and quiets build spam unless preparation fails", () => {
    for (const step of steps) {
      const commands = step.commands;
      const tempLog = commands.findIndex((command) =>
        command.includes('prepare_log="$(mktemp'),
      );
      const prerequisites = commands.findIndex((command) =>
        command.includes("/scripts/prepare-ci.ts"),
      );
      const failureDump = commands.findIndex((command) =>
        command.includes(
          'if [ "$prepare_status" -ne 0 ]; then cat "$prepare_log"',
        ),
      );
      const audit = commands.findIndex((command) =>
        command.includes("test:e2e:ci"),
      );
      expect(tempLog).toBeGreaterThan(
        commands.findIndex((command) => command.includes("toolchain.sh")),
      );
      expect(prerequisites).toBeGreaterThan(tempLog);
      expect(commands[prerequisites]).toContain('>"$prepare_log" 2>&1');
      expect(commands[prerequisites]).toContain("|| prepare_status=$?");
      expect(failureDump).toBeGreaterThan(prerequisites);
      expect(commands[failureDump]).toContain('exit "$prepare_status"');
      expect(failureDump).toBeLessThan(audit);
      expect(commands).toContain('rm -f "$prepare_log"');
    }
  });

  test("namespaces and indexes the JUnit reports even when the audit fails", () => {
    const commands = steps[0]?.commands ?? [];
    const audit = commands.findIndex((command) =>
      command.includes("test:e2e:ci"),
    );
    expect(commands[audit]).toContain("|| audit_status=$?");
    expect(commands.slice(audit + 1)).toEqual([
      "bun --no-install scripts/ci/namespace-playwright-reports.ts",
      "bun --no-install scripts/ci/write-ci-report-index.ts",
      'exit "$audit_status"',
    ]);
  });

  test("holds no credential beyond the install token", () => {
    for (const step of steps) {
      expect(step.secrets?.map((grant) => grant.env)).toEqual([
        "GITHUB_DOWNLOAD_TOKEN",
      ]);
    }
  });

  test.each([
    [`${SCOUT}/frontend/src/pages/index.astro`, ["public"]],
    [`${SCOUT}/docs-site/src/content/docs/index.md`, ["docs"]],
    [`${SCOUT}/app/src/routes/reports/report-detail.tsx`, ["app"]],
    [
      `${SCOUT}/backend/scripts/seed-design-audit.ts`,
      ["public", "docs", "app"],
    ],
    [
      `${SCOUT}/backend/src/trpc/router/auth.router.ts`,
      ["public", "docs", "app"],
    ],
    [`${SCOUT}/domain/src/identity/brands.ts`, ["public", "docs", "app"]],
    [`${SCOUT}/report/src/index.ts`, ["public", "docs", "app"]],
    [`${SCOUT}/temporal/src/index.ts`, ["public", "docs", "app"]],
    [`${SCOUT}/data/src/index.ts`, ["public", "docs", "app"]],
    [`${SCOUT}/design-system/styles/components.css`, ["public", "docs", "app"]],
    ["packages/astro-opengraph-images/src/index.ts", ["public", "docs"]],
    ["ci/ci-playwright/DIGEST", ["public", "docs", "app"]],
    [
      `${SCOUT}/design-audit/tests/__screenshots__/design-audit.spec.ts-snapshots/home-modern-dark-chromium-desktop.png`,
      ["public", "docs", "app"],
    ],
    [
      "packages/scout-for-lol/scripts/dev/dev-web.ts",
      ["public", "docs", "app"],
    ],
  ])("%s selects %j", (file, surfaces) => {
    expect(auditKeys([file])).toEqual(
      surfaces.flatMap((surface) =>
        surface === "app"
          ? ["scout-design-audit-app-1", "scout-design-audit-app-2"]
          : [`scout-design-audit-${surface}`],
      ),
    );
  });

  test("an unrelated change runs none of it", () => {
    expect(auditKeys(["packages/homelab/src/cdk8s/src/index.ts"])).toEqual([]);
    expect(auditKeys(["packages/sjer.red/src/pages/index.astro"])).toEqual([]);
  });

  test("a change to the lane itself or to CI selection runs every surface", () => {
    const all = [
      "scout-design-audit-public",
      "scout-design-audit-docs",
      "scout-design-audit-app-1",
      "scout-design-audit-app-2",
    ];
    expect(
      auditKeys([
        "packages/woodpecker-config-extension/src/pipeline/lanes/scout-design-audit.ts",
      ]),
    ).toEqual(all);
    // Fail open on an unknown diff, as every guarded lane does.
    expect(auditKeys([])).toEqual(all);
  });

  test("never runs on the default branch: the nightly owns it", () => {
    expect(
      auditKeys([`${SCOUT}/frontend/src/pages/index.astro`], "push"),
    ).toEqual([]);
  });

  test("requires the selected surfaces in the PR completion verdict", () => {
    const selected = selectSteps(
      buildPipelineSteps({ images: TEST_IMAGES, changedBase: "x" }),
      {
        event: "pull_request",
        branch: "feature",
        defaultBranch: "main",
        changedFiles: [`${SCOUT}/frontend/src/pages/index.astro`],
      },
    );
    const completion = completionStep(selected, TEST_IMAGES.base);
    expect(
      completion.dependsOn?.filter((key) =>
        key.startsWith("scout-design-audit"),
      ),
    ).toEqual(["scout-design-audit-public"]);
    expect(completion.environment?.["CI_EXPECTED_CONTEXTS"]).toContain(
      "ci/woodpecker/pr/scout-design-audit-public",
    );
  });
});

describe("combined Scout site checks", () => {
  const steps = scoutDesignAuditPullRequestSteps(TEST_IMAGES);
  test("a lone site and both app shards keep their complete commands", () => {
    for (const omitted of [
      "scout-design-audit-public",
      "scout-design-audit-docs",
    ]) {
      const selected = steps.filter((step) => step.key !== omitted);
      expect(balanceTrainAudits(selected)).toEqual(selected);
    }
  });

  test("keeps the original resource tiers for full groups, partial groups and leaf verification", () => {
    const full = buildPipelineSteps({ images: TEST_IMAGES, changedBase: "x" });
    expect(balanceTrainAudits(full).map((step) => step.resources)).toEqual(
      full.map((step) => step.resources),
    );
    for (const omitted of ["verify", ...steps.map(({ key }) => key)]) {
      const partial = full.filter(({ key }) => key !== omitted);
      expect(balanceTrainAudits(partial).map((step) => step.resources)).toEqual(
        partial.map((step) => step.resources),
      );
    }
    const leaf = buildPipelineSteps({
      images: TEST_IMAGES,
      changedBase: "x",
      verifyResources: TURBO_VERIFY_LEAF_TIER,
    });
    expect(balanceTrainAudits(leaf).map((step) => step.resources)).toEqual(
      leaf.map((step) => step.resources),
    );
  });

  test("pairing site jobs preserves every status, resource and grant", () => {
    const selected = [...steps].reverse();
    const paired = balanceTrainAudits(selected);
    const stable = (step: (typeof selected)[number]) => ({
      ...step,
      label: undefined,
      commands: undefined,
    });
    expect(paired.map((step) => stable(step))).toEqual(
      selected.map((step) => stable(step)),
    );
    expect(paired.filter(({ key }) => key.includes("-app-"))).toEqual(
      selected.filter(({ key }) => key.includes("-app-")),
    );
    for (const [site, part] of [
      ["public", "1-1"],
      ["docs", "2-2"],
    ] as const) {
      const commands = paired.find(
        (step) => step.key === `scout-design-audit-${site}`,
      )?.commands;
      expect(
        commands?.find((line) => line.includes("/scripts/prepare-ci.ts")),
      ).toContain("SCOUT_DESIGN_AUDIT_SURFACES=public,docs ");
      const command = commands?.find((line) => line.includes("test:e2e:ci"));
      expect(command).toContain("SCOUT_DESIGN_AUDIT_SURFACES=public,docs ");
      expect(command).toContain("SCOUT_DESIGN_AUDIT_GOLDEN_ONLY=true ");
      const projects = "chromium-desktop,chromium-mobile";
      expect(command).toContain(`SCOUT_DESIGN_AUDIT_PROJECTS=${projects} `);
      expect(command).toContain("SCOUT_DESIGN_AUDIT_SHARD_COUNT=2 ");
      expect(command).toContain(`SCOUT_DESIGN_AUDIT_SHARDS=${part} `);
    }
  });
});
describe("nightly design audit", () => {
  const step = scoutDesignAuditNightlyStep(TEST_IMAGES);

  test("is the complete audit in the pinned browser image, sized for the reviewed 16 GiB pod", () => {
    expect(step.key).toBe(SCOUT_DESIGN_AUDIT_NIGHTLY_KEY);
    expect(step.image).toBe(TEST_IMAGES.playwright);
    expect(step.dependsOn).toEqual([]);
    expect(step.resources.memoryLimit).toBe("16Gi");
    expect(step.resources.cpuRequest).toBe(BROWSER_TIER.cpuRequest);
    expect(step.timeoutMinutes).toBeGreaterThanOrEqual(90);
    expect(step.concurrency).toEqual({
      limit: 1,
      group: SCOUT_DESIGN_AUDIT_NIGHTLY_KEY,
    });
    expect(step.commands[0]).toBe(
      "MISE_TOOLCHAIN_SCOPE=postgres . ci/scripts/toolchain.sh",
    );
    expect(step.commands[1]).not.toContain("SCOUT_DESIGN_AUDIT_SURFACES=");
    expect(step.commands[1]?.split("\n")).toContain(
      "bun --no-install run --cwd packages/scout-for-lol/packages/design-audit test:e2e:ci || audit_status=$?",
    );
  });

  test("sends its results to Test Engine, which no pull-request audit can", () => {
    expect(step.commands).toHaveLength(2);
    expect(step.commands[1]).toContain(
      `run-with-diagnostics.ts ${SCOUT_DESIGN_AUDIT_NIGHTLY_KEY} --`,
    );
    expect(step.environment).toHaveProperty("TEST_ENGINE_INGEST_URL");
    expect(step.secrets?.map((grant) => grant.env).toSorted()).toEqual([
      "GITHUB_DOWNLOAD_TOKEN",
      "SEAWEEDFS_HANDOFF_ACCESS_KEY_ID",
      "SEAWEEDFS_HANDOFF_SECRET_ACCESS_KEY",
      "TEST_ENGINE_INGEST_TOKEN",
    ]);
    for (const pullRequest of scoutDesignAuditPullRequestSteps(TEST_IMAGES)) {
      expect(pullRequest.environment).toBeUndefined();
      expect(pullRequest.commands.join("\n")).not.toContain(
        "run-with-diagnostics",
      );
    }
  });

  test("is not part of the ordinary graph", () => {
    const graph = buildPipelineSteps({ images: TEST_IMAGES, changedBase: "x" });
    expect(graph.map((candidate) => candidate.key)).not.toContain(
      SCOUT_DESIGN_AUDIT_NIGHTLY_KEY,
    );
  });
});
