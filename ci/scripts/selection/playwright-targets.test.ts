import { describe, expect, test } from "vitest";
import {
  loadWorkspaces,
  type WorkspacePackage,
} from "../selectors/select-image-targets-workspaces.ts";
import { MERGE_TRAIN_BROWSER_PARTITION_INCLUDE } from "../../../packages/woodpecker-config-extension/src/pipeline/lanes/playwright-train-paths.ts";
import { globalPaths } from "../migration-core.ts";
import {
  PLAYWRIGHT_TARGETS,
  additionalPlaywrightInstallFilters,
  playwrightReportFilename,
  playwrightTask,
  playwrightTasks,
  selectPlaywrightTargets,
} from "./playwright-targets.ts";
import { partitionPlaywrightSelection } from "./playwright-partition.ts";

const workspaces = new Map<string, WorkspacePackage>([
  [
    "@shepherdjerred/delivery",
    { dir: "packages/delivery/", workspaceDependencies: [] },
  ],
  [
    "@shepherdjerred/tracker",
    { dir: "packages/tracker/", workspaceDependencies: [] },
  ],
  [
    "@shepherdjerred/tasknotes-web",
    { dir: "packages/tasknotes-web/", workspaceDependencies: [] },
  ],
  [
    "tasknotes-server",
    { dir: "packages/tasknotes-server/", workspaceDependencies: [] },
  ],
  [
    "@shepherdjerred/artifacts",
    { dir: "packages/artifacts/", workspaceDependencies: [] },
  ],
  ["sjer.red", { dir: "packages/sjer.red/", workspaceDependencies: [] }],
  [
    "@shepherdjerred/docs-wiki",
    { dir: "packages/docs/wiki/", workspaceDependencies: [] },
  ],
  [
    "@shepherdjerred/alert-dashboard",
    {
      dir: "packages/alert-dashboard/",
      workspaceDependencies: ["@shepherdjerred/security"],
    },
  ],
  [
    "@shepherdjerred/security",
    { dir: "packages/security/", workspaceDependencies: [] },
  ],
  [
    "@shepherdjerred/media",
    {
      dir: "packages/media/",
      workspaceDependencies: ["@shepherdjerred/config"],
    },
  ],
  [
    "@shepherdjerred/orange",
    { dir: "packages/orange/", workspaceDependencies: [] },
  ],
  [
    "@shepherdjerred/browser",
    { dir: "packages/browser/", workspaceDependencies: [] },
  ],
  [
    "@shepherdjerred/temporal",
    {
      dir: "packages/temporal/",
      workspaceDependencies: ["@shepherdjerred/browser"],
    },
  ],
  [
    "@shepherdjerred/console-ui",
    { dir: "packages/console-ui/", workspaceDependencies: [] },
  ],
  [
    "@shepherdjerred/test-engine",
    { dir: "packages/test-engine/", workspaceDependencies: [] },
  ],
  [
    "@shepherdjerred/console-client",
    { dir: "packages/console-client/", workspaceDependencies: [] },
  ],
  [
    "@shepherdjerred/flags",
    { dir: "packages/flags/", workspaceDependencies: [] },
  ],
  [
    "@shepherdjerred/finance",
    { dir: "packages/finance/", workspaceDependencies: [] },
  ],
  [
    "@shepherdjerred/golink",
    { dir: "packages/golink/", workspaceDependencies: [] },
  ],
  [
    "@shepherdjerred/mail",
    { dir: "packages/mail/", workspaceDependencies: [] },
  ],
  [
    "@shepherdjerred/charts",
    { dir: "packages/charts/", workspaceDependencies: [] },
  ],
  [
    "@shepherdjerred/ci-cache",
    { dir: "packages/ci-cache/", workspaceDependencies: [] },
  ],
  [
    "@shepherdjerred/storm-account",
    {
      dir: "packages/storm-account/",
      workspaceDependencies: ["@shepherdjerred/storm-theme"],
    },
  ],
  [
    "@shepherdjerred/storm-livemap",
    {
      dir: "packages/storm-livemap/",
      workspaceDependencies: ["@shepherdjerred/storm-theme"],
    },
  ],
  [
    "@shepherdjerred/storm-stats",
    {
      dir: "packages/storm-stats/",
      workspaceDependencies: ["@shepherdjerred/storm-theme"],
    },
  ],
  [
    "@shepherdjerred/storm-theme",
    { dir: "packages/storm-theme/", workspaceDependencies: [] },
  ],
  [
    "@shepherdjerred/streambot",
    { dir: "packages/streambot/", workspaceDependencies: [] },
  ],
  [
    "@shepherdjerred/errors",
    { dir: "packages/errors/", workspaceDependencies: [] },
  ],
  [
    "@shepherdjerred/console-audit",
    {
      dir: "packages/console-audit/",
      workspaceDependencies: ["@shepherdjerred/console-ui"],
    },
  ],
  ...["feeds", "experiments", "agents", "analytics"].map(
    (name): [string, WorkspacePackage] => [
      `@shepherdjerred/${name}`,
      { dir: `packages/${name}/`, workspaceDependencies: [] },
    ],
  ),
  [
    "@shepherdjerred/config",
    { dir: "packages/config/", workspaceDependencies: [] },
  ],
  [
    "@scout-for-lol/app",
    {
      dir: "packages/scout-for-lol/packages/app/",
      workspaceDependencies: [
        "@scout-for-lol/backend",
        "@scout-for-lol/data",
        "@scout-for-lol/design-system",
        "@scout-for-lol/report",
      ],
    },
  ],
  [
    "@scout-for-lol/backend",
    {
      dir: "packages/scout-for-lol/packages/backend/",
      workspaceDependencies: [],
    },
  ],
  [
    "@scout-for-lol/report",
    {
      dir: "packages/scout-for-lol/packages/report/",
      workspaceDependencies: ["@scout-for-lol/data"],
    },
  ],
  [
    "@scout-for-lol/design-system",
    {
      dir: "packages/scout-for-lol/packages/design-system/",
      workspaceDependencies: ["@scout-for-lol/data"],
    },
  ],
  [
    "@scout-for-lol/data",
    {
      dir: "packages/scout-for-lol/packages/data/",
      workspaceDependencies: [],
    },
  ],
]);

function packages(
  selection: Awaited<ReturnType<typeof selectPlaywrightTargets>>,
) {
  return selection.targets.map((target) => target.package);
}

describe("Playwright partition assignment", () => {
  test("the shared port resolver selects every Playwright harness", async () => {
    const selection = await selectPlaywrightTargets(
      ["scripts/lib/e2e/e2e-port.ts"],
      ".",
      workspaces,
    );
    const e2e = PLAYWRIGHT_TARGETS.filter((target) =>
      playwrightTasks(target).includes("test:e2e"),
    );
    expect(packages(selection)).toEqual(
      expect.arrayContaining(e2e.map((target) => target.package)),
    );
    expect(selection.globalReason).toBeNull();
  });
  test.each([
    {
      changed: ["packages/delivery/src/client/app.tsx"],
      primary: [],
      apps: ["@shepherdjerred/console-audit"],
      media: ["@shepherdjerred/delivery"],
    },
    {
      changed: ["packages/artifacts/src/client/app.tsx"],
      primary: [],
      apps: ["@shepherdjerred/artifacts", "@shepherdjerred/console-audit"],
      media: [],
    },
    {
      changed: ["packages/media/src/client/library/page.tsx"],
      primary: [],
      apps: [],
      media: ["@shepherdjerred/media"],
    },
    {
      changed: ["packages/tasknotes-server/src/web-ui.ts"],
      primary: [],
      apps: [],
      media: ["@shepherdjerred/tasknotes-web"],
    },
    {
      changed: [
        "packages/delivery/src/client/app.tsx",
        "packages/alert-dashboard/src/client/app.tsx",
        "packages/tasknotes-server/src/web-ui.ts",
        "packages/media/src/client/library/page.tsx",
      ],
      primary: ["@shepherdjerred/alert-dashboard"],
      apps: ["@shepherdjerred/console-audit"],
      media: [
        "@shepherdjerred/delivery",
        "@shepherdjerred/tasknotes-web",
        "@shepherdjerred/media",
      ],
    },
    { changed: ["README.md"], primary: [], apps: [], media: [] },
  ])(
    "filters a path selection with possible empty lanes for $changed",
    async ({ changed, primary, apps, media }) => {
      const selected = await selectPlaywrightTargets(changed, ".", workspaces);
      const primarySelection = partitionPlaywrightSelection(
        selected,
        "primary",
      );
      const appsSelection = partitionPlaywrightSelection(selected, "apps");
      const mediaSelection = partitionPlaywrightSelection(selected, "media");

      expect(packages(primarySelection)).toEqual(primary);
      expect(packages(appsSelection)).toEqual(apps);
      expect(packages(mediaSelection)).toEqual(media);
      expect(primarySelection.mode).toBe("selected");
      expect(appsSelection.mode).toBe("selected");
      expect(mediaSelection.mode).toBe("selected");
      expect({
        ...primarySelection.reasons,
        ...appsSelection.reasons,
        ...mediaSelection.reasons,
      }).toEqual(selected.reasons);
    },
  );
});

describe("Playwright target selection", () => {
  test("selects Facet browser acceptance for its same-origin server changes", async () => {
    const packageName = "@shepherdjerred/tasknotes-web";
    expect(
      packages(
        await selectPlaywrightTargets(
          ["packages/tasknotes-server/src/web-ui.ts"],
          ".",
          workspaces,
        ),
      ),
    ).toEqual([packageName]);
    expect(additionalPlaywrightInstallFilters([packageName])).toEqual([
      "tasknotes-server",
    ]);
  });

  test("selects Delivery browser acceptance for its service or UI changes", async () => {
    expect(
      packages(
        await selectPlaywrightTargets(
          ["packages/delivery/src/client/app.tsx"],
          ".",
          workspaces,
        ),
      ),
    ).toEqual(["@shepherdjerred/delivery", "@shepherdjerred/console-audit"]);
  });
  test("selects Media browser acceptance for its client, fixtures, or dependencies", async () => {
    for (const changed of [
      "packages/media/src/client/library/page.tsx",
      "packages/media/src/testing/fixture-api/library.ts",
      "packages/config/src/index.ts",
    ]) {
      expect(
        packages(await selectPlaywrightTargets([changed], ".", workspaces)),
      ).toEqual(["@shepherdjerred/media"]);
    }
  });
  test("selects only reverse-dependent browser targets", async () => {
    expect(
      packages(
        await selectPlaywrightTargets(
          ["packages/scout-for-lol/packages/backend/src/prompt.ts"],
          ".",
          workspaces,
        ),
      ),
    ).toEqual(["@scout-for-lol/app"]);
    expect(
      packages(
        await selectPlaywrightTargets(
          ["packages/scout-for-lol/packages/data/src/model.ts"],
          ".",
          workspaces,
        ),
      ),
    ).toEqual(["@scout-for-lol/app", "@scout-for-lol/design-system"]);
  });

  test("selects the app catalog for its own components", async () => {
    expect(
      packages(
        await selectPlaywrightTargets(
          [
            "packages/scout-for-lol/packages/app/src/components/chrome/section.tsx",
          ],
          ".",
          workspaces,
        ),
      ),
    ).toEqual(["@scout-for-lol/app"]);
    expect(additionalPlaywrightInstallFilters(["@scout-for-lol/app"])).toEqual(
      [],
    );
    expect(additionalPlaywrightInstallFilters(["sjer.red"])).toEqual([]);
  });

  test("selects every target for shared browser machinery", async () => {
    for (const changedPath of [
      "ci/ci-playwright/Dockerfile",
      "ci/scripts/selection/playwright-comparison.ts",
      "ci/scripts/selection/playwright-gate-inputs.ts",
      "ci/scripts/selection/playwright-lock-inputs.ts",
      "ci/scripts/selection/playwright-target-inputs.ts",
      "ci/scripts/selection/playwright-partition.ts",
      "ci/scripts/selection/playwright-baseline.ts",
      "ci/scripts/selection/playwright-install.ts",
      "scripts/ci/verify/page-dates.ts",
      "scripts/ci/verify/toolchain.ts",
      "ci/scripts/selectors/site-lane-paths.ts",
      "packages/ops-model/src/images/image-selection-lockfile.ts",
      "scripts/ci-test-manifest.json",
      "scripts/lib/json.ts",
    ]) {
      const selection = await selectPlaywrightTargets(
        [changedPath],
        ".",
        workspaces,
      );
      expect(selection.mode).toBe("all");
      expect(packages(selection)).toEqual(
        PLAYWRIGHT_TARGETS.map((target) => target.package),
      );
    }
  });

  test("selects artifact producers for every global deployment input", async () => {
    for (const input of globalPaths) {
      for (const changedPath of [input, `${input}/nested.ts`]) {
        const selection = await selectPlaywrightTargets(
          [changedPath],
          ".",
          workspaces,
        );
        expect(selection.mode, changedPath).toBe("all");
        expect(packages(selection), changedPath).toEqual(
          PLAYWRIGHT_TARGETS.map((target) => target.package),
        );
      }
    }
  });

  test("does not match a sibling of a global input directory", async () => {
    const selection = await selectPlaywrightTargets(
      ["packages/woodpecker-config-extension/src-other/example.ts"],
      ".",
      workspaces,
    );
    expect(packages(selection)).toEqual([]);
  });

  test.each(["scripts/release/deploy-site.ts", "scripts/lib/sites/build.ts"])(
    "selects only static artifact producers for %s",
    async (changedPath) => {
      expect(
        packages(await selectPlaywrightTargets([changedPath], ".", workspaces)),
      ).toEqual(["sjer.red", "@shepherdjerred/docs-wiki"]);
    },
  );

  test("selects sjer.red for its build checker changes", async () => {
    expect(
      packages(
        await selectPlaywrightTargets(
          ["scripts/checks/check-built-internal-links.ts"],
          ".",
          workspaces,
        ),
      ),
    ).toEqual(["sjer.red"]);
  });

  test("selects no browser suite for an unrelated package", async () => {
    expect(
      packages(
        await selectPlaywrightTargets(
          ["packages/leetcode/src/example.ts"],
          ".",
          workspaces,
        ),
      ),
    ).toEqual([]);
  });
});

describe("Vitest browser-mode targets", () => {
  test("selects console-ui's Vitest browser suite for its changes", async () => {
    const selection = await selectPlaywrightTargets(
      ["packages/console-ui/src/components/button.tsx"],
      ".",
      workspaces,
    );
    // Every console renders console-ui, so the audit runs too.
    expect(packages(selection)).toEqual([
      "@shepherdjerred/console-ui",
      "@shepherdjerred/console-audit",
    ]);
    expect(selection.targets.map((target) => playwrightTask(target))).toEqual([
      "test:browser",
      "test:browser",
    ]);
  });

  test("selects storm-theme's suite and its consumers' for the shared parts", async () => {
    const selection = await selectPlaywrightTargets(
      ["packages/storm-theme/src/react/select.tsx"],
      ".",
      workspaces,
    );
    expect(packages(selection)).toEqual([
      "@shepherdjerred/storm-account",
      "@shepherdjerred/storm-livemap",
      "@shepherdjerred/storm-stats",
      "@shepherdjerred/storm-theme",
    ]);
    expect(selection.targets.map((target) => playwrightTask(target))).toEqual([
      "test:browser",
      "test:browser",
      "test:browser",
      "test:browser",
    ]);
  });

  test("selects the browser daemon's Chromium suite for its changes", async () => {
    const selection = await selectPlaywrightTargets(
      ["packages/browser/src/engine/chromium.ts"],
      ".",
      workspaces,
    );
    // Promotion's client is tested against this service, so it runs too.
    expect(packages(selection)).toEqual([
      "@shepherdjerred/browser",
      "@shepherdjerred/temporal",
    ]);
    expect(selection.targets.map((target) => playwrightTask(target))).toEqual([
      "test:browser",
      "test:browser",
    ]);
  });

  test("selects the console audit for a console it serves", async () => {
    const selection = await selectPlaywrightTargets(
      ["packages/feeds/src/client/app.tsx"],
      ".",
      workspaces,
    );
    expect(packages(selection)).toEqual(["@shepherdjerred/console-audit"]);
    expect(additionalPlaywrightInstallFilters(packages(selection))).toContain(
      "@shepherdjerred/feeds",
    );

    const errorsSelection = await selectPlaywrightTargets(
      ["packages/errors/src/client/app.tsx"],
      ".",
      workspaces,
    );
    expect(packages(errorsSelection)).toEqual([
      "@shepherdjerred/errors",
      "@shepherdjerred/console-audit",
    ]);
  });

  test("selects the console audit when a Hub-hosted module changes", async () => {
    const selection = await selectPlaywrightTargets(
      ["packages/security/src/client/findings-page.tsx"],
      ".",
      workspaces,
    );
    expect(packages(selection)).toEqual([
      "@shepherdjerred/alert-dashboard",
      "@shepherdjerred/console-audit",
    ]);
  });

  test("preserves the primary task for Playwright and Vitest targets", () => {
    const tasks = new Map(
      PLAYWRIGHT_TARGETS.map((target) => [
        target.package,
        playwrightTask(target),
      ]),
    );
    expect(tasks.get("@shepherdjerred/delivery")).toBe("test:e2e");
    expect(tasks.get("@shepherdjerred/console-ui")).toBe("test:browser");
    expect(tasks.get("@shepherdjerred/errors")).toBe("test:browser");
    expect(tasks.get("@shepherdjerred/console-audit")).toBe("test:browser");
    expect(tasks.get("@scout-for-lol/design-system")).toBe("test:browser");
    expect(tasks.get("@scout-for-lol/app")).toBe("test:browser");
  });

  test.each(["delivery", "alert-dashboard"])(
    "tracks independent Playwright and Vitest reports for %s",
    (name) => {
      const target = PLAYWRIGHT_TARGETS.find(
        (entry) => entry.package === `@shepherdjerred/${name}`,
      );
      if (target === undefined) throw new Error(`Missing target for ${name}`);
      expect(target.reportDirectory).toBe(`shepherdjerred__${name}`);
      expect(playwrightTasks(target)).toEqual(["test:e2e", "test:browser"]);
      expect(
        playwrightTasks(target).map((task) => playwrightReportFilename(task)),
      ).toEqual(["playwright.xml", "vitest-browser.xml"]);
    },
  );

  test("MERGE_TRAIN_BROWSER_PARTITION_INCLUDE covers every partition selected for shared frontend dependencies", async () => {
    const repoRoot = new URL("../../..", import.meta.url).pathname;
    const liveWorkspaces = await loadWorkspaces(repoRoot);
    const globsByPartition = {
      primary: MERGE_TRAIN_BROWSER_PARTITION_INCLUDE["playwright-e2e"].map(
        (pattern) => new Bun.Glob(pattern),
      ),
      apps: MERGE_TRAIN_BROWSER_PARTITION_INCLUDE["playwright-apps-e2e"].map(
        (pattern) => new Bun.Glob(pattern),
      ),
      media: MERGE_TRAIN_BROWSER_PARTITION_INCLUDE["playwright-media-e2e"].map(
        (pattern) => new Bun.Glob(pattern),
      ),
    } as const;

    const sharedFrontendSamples = [
      "packages/loaded/src/react.tsx",
      "packages/console-ui/src/button.tsx",
      "packages/console-client/src/index.ts",
      "packages/ops-model/src/index.ts",
      "packages/errors-config/src/index.ts",
      "packages/feature-flags/src/index.ts",
      "packages/agent-identity/src/index.ts",
      "packages/analytics-client/src/index.ts",
      "packages/incidents/src/client/App.tsx",
      "packages/security/src/client/findings-page.tsx",
      "packages/webring/src/index.ts",
      "packages/text/src/index.ts",
      "scripts/lib/e2e/e2e-port.ts",
      "config/analytics-sites.json",
    ] as const;

    for (const sample of sharedFrontendSamples) {
      const selection = await selectPlaywrightTargets(
        [sample],
        repoRoot,
        liveWorkspaces,
      );
      for (const partition of ["primary", "apps", "media"] as const) {
        const partitioned = partitionPlaywrightSelection(selection, partition);
        if (partitioned.targets.length === 0) continue;
        expect(
          globsByPartition[partition].some((glob) => glob.match(sample)),
          `${sample} selects ${partition} targets (${partitioned.targets.map((target) => target.package).join(", ")}) and must match MERGE_TRAIN_BROWSER_PARTITION_INCLUDE`,
        ).toBe(true);
      }
    }
  });
});
