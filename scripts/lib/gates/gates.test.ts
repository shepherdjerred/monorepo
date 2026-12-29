import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { scopedKnipTask } from "./knip.ts";
import { applyHermeticGitEnv, createTempGitRepo } from "../test-git.ts";
import type { TempGitRepo } from "../test-git.ts";
import { VERIFY_TASKS } from "../../verify-tasks.ts";
import { runVerifySteps } from "../../ci/verify/steps.ts";
import { scriptCoverageTasks } from "./coverage.ts";
import { ROOT_GATES, TRAIN_GATES } from "./definitions.ts";
import { main } from "./gates.ts";
import { gitText } from "./git.ts";
import {
  affectsImageSelectors,
  CHART_TESTS,
  CONTRACT_TESTS,
  contractFix,
  contractTestsFor,
  SELECTOR_TESTS,
  TOOLCHAIN_TEST,
} from "./contract-tests.ts";
import { failedContractTests, failedTasks, READER_CHECK } from "./turbo.ts";

let repo: TempGitRepo;
let origin: string;
let cacheRoot: string;
let restoreEnv: () => void;

async function put(file: string, text: string): Promise<void> {
  const target = path.join(repo.directory, file);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, text);
}

async function commit(message: string): Promise<void> {
  await repo.git(["add", "--all"]);
  await repo.git(["commit", "--quiet", "-m", message]);
}

beforeEach(async () => {
  repo = await createTempGitRepo("gates-repo-");
  restoreEnv = applyHermeticGitEnv(repo.directory);
  origin = await mkdtemp(path.join(tmpdir(), "gates-origin-"));
  cacheRoot = await mkdtemp(path.join(tmpdir(), "gates-cache-"));
  await repo.git(["init", "--quiet", "--bare", origin]);
  await repo.git(["remote", "add", "origin", origin]);
  await put("package.json", JSON.stringify({ workspaces: ["packages/a"] }));
  await put(
    "packages/a/package.json",
    JSON.stringify({ name: "a", scripts: { lint: "true" } }),
  );
  await commit("base");
  await repo.git(["push", "--quiet", "origin", "main"]);
  await repo.git(["switch", "--quiet", "-c", "feature"]);
});

afterEach(async () => {
  restoreEnv();
  await repo.cleanup();
  await rm(origin, { recursive: true, force: true });
  await rm(cacheRoot, { recursive: true, force: true });
});

type Seen = { files: string[]; tasks: readonly string[] };

/** Runs the gates with `fails` deciding which tasks fail in each checkout. */
async function gates(
  fails: (tree: string) => string[],
  args: readonly string[] = [],
  platform: NodeJS.Platform = "linux",
): Promise<{ code: number; seen: Seen[] }> {
  const seen: Seen[] = [];
  const code = await main(repo.directory, args, {
    cacheRoot,
    platform,
    install: () => Promise.resolve(),
    runTasks: async (tree, _base, tasks) => {
      const present = await readdir(path.join(tree, "packages/a"));
      const files = present.filter((file) => file.endsWith(".ts")).toSorted();
      seen.push({ files, tasks });
      return fails(tree).filter((task) => tasks.includes(task));
    },
  });
  return { code, seen };
}

describe("git-spice member sizes", () => {
  const parent = { branch: "feature", base: "main", pr: 11 };
  const child = { branch: "upper", base: "feature", pr: 12 };
  async function stack(lower: number, upper: number) {
    await put("packages/a/lower.ts", "export {};\n".repeat(lower));
    await commit("lower");
    await repo.git(["switch", "--quiet", "-c", child.branch]);
    await put("packages/a/upper.ts", "export {};\n".repeat(upper));
    await commit("upper");
    await repo.git(["switch", "--quiet", "main"]);
  }

  const run = (members: (typeof parent)[]) =>
    gates(
      () => [],
      ["--ref", "refs/heads/upper", "--members", JSON.stringify(members)],
    );

  test.each([10, 3001])(
    "a merge conflict still checks the member's own %i added lines",
    async (lines) => {
      await stack(10, lines);
      await put("packages/a/upper.ts", "export const main = 1;\n");
      await commit("main advances");
      await repo.git(["push", "--quiet", "origin", "main"]);

      const { code, seen } = await run([parent, child]);
      expect(code).toBe(lines > 3000 ? 1 : 0);
      expect(seen).toHaveLength(lines > 3000 ? 0 : 1);
    },
  );

  test("checks two small members separately with one graph on the combined tip", async () => {
    await stack(2000, 2000);
    const { code, seen } = await run([parent, child]);
    expect(code).toBe(0);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.files).toEqual(["lower.ts", "upper.ts"]);
  });

  test("an oversized child blocks before the tip graph runs", async () => {
    await stack(10, 3001);
    expect(await run([child])).toEqual({ code: 1, seen: [] });
  });

  test("checks an unsubmitted parent only as the base, and catches it on stack submit", async () => {
    await stack(3001, 10);
    const single = await run([child]);
    expect(single.code).toBe(0);
    const log = vi.spyOn(console, "log");
    try {
      const result = await run([parent, child]);
      expect(result).toEqual({ code: 1, seen: [] });
      expect(log).toHaveBeenCalledWith(
        expect.stringContaining("PR #11 (feature): 3001 added source lines"),
      );
      expect(log).toHaveBeenCalledWith(
        expect.stringContaining("PR #12 (upper): 10 added source lines"),
      );
    } finally {
      log.mockRestore();
    }
  });
});

describe("owner checks", () => {
  const keyboard = "test:e2e:keyboard";

  test.each([
    ["media", "src/client/main.tsx", true],
    ["media", "src/client/styles/index.css", true],
    ["media", "vite.config.ts", true],
    ["media", "scripts/check-client-css.ts", true],
    ["media", "src/server/route.test.ts", false],
    ["artifacts", "src/client/pages/focused-view.tsx", true],
    ["artifacts", "src/client/shell/shortcuts.test.ts", false],
  ] as const)("checks %s/%s on submit", async (workspace, file, selected) => {
    const root = `packages/${workspace}`;
    const name = `@shepherdjerred/${workspace}`;
    const script = workspace === "media" ? "build" : keyboard;
    const task = `${name}#${script}`;
    const scripts = { lint: "true", [script]: "true" };
    await put(
      "package.json",
      JSON.stringify({ workspaces: ["packages/a", root] }),
    );
    await put(`${root}/package.json`, JSON.stringify({ name, scripts }));
    await commit("workspace on main");
    await repo.git(["push", "--quiet", "origin", "HEAD:main"]);
    await put(`${root}/${file}`, "changed");
    await commit("change workspace");
    const { code, seen } = await gates(() => [task]);
    expect(code).toBe(0);
    expect(seen[0]?.tasks.includes(task)).toBe(selected);
    expect(seen[1]?.tasks).toEqual(selected ? [task] : undefined);
  });

  test("older main can share a lint failure but never a new keyboard check", async () => {
    const name = "@shepherdjerred/artifacts";
    const root = "packages/artifacts";
    const file = `${root}/package.json`;
    const scripts = { lint: "true" };
    await put(
      "package.json",
      JSON.stringify({ workspaces: ["packages/a", root] }),
    );
    await put(file, JSON.stringify({ name, scripts }));
    await commit("main before keyboard check");
    await repo.git(["push", "--quiet", "origin", "HEAD:main"]);
    const added = { ...scripts, [keyboard]: "true" };
    await put(file, JSON.stringify({ name, scripts: added }));
    await put(`${root}/src/client/app.tsx`, "export {};");
    const lint = `${name}#lint`;
    const { code, seen } = await gates(() => [lint, `${name}#${keyboard}`]);
    expect(code).toBe(1);
    expect(seen[1]?.tasks).toEqual([lint]);
  });
});

describe("browser action advisory", () => {
  const spec = "packages/a/e2e/reader.spec.ts";
  const source = "packages/a/src/copy.ts";
  const label = "Keep for good";
  const action =
    'await page.getByRole("button", { name: /^Keep for good/u }).click();';

  async function browserBase() {
    await put(
      "packages/a/package.json",
      JSON.stringify({
        name: "a",
        scripts: { lint: "true", "test:e2e": "false" },
      }),
    );
    await put(source, 'export const text = "Keep for good – café";');
    await put(
      spec,
      [
        "// browser",
        'test("reader", async () => {',
        action,
        action,
        "});",
      ].join("\n"),
    );
    await commit("browser on main");
    await repo.git(["push", "--quiet", "origin", "HEAD:main"]);
  }

  test("names the affected test once without publishing copy or blocking a push", async () => {
    await browserBase();
    await put(
      source,
      '// Keep for good – café\nexport const text = "Permanent";',
    );
    const log = vi.spyOn(console, "log");
    try {
      const { code, seen } = await gates(() => []);
      expect(code).toBe(0);
      expect(seen[0]?.tasks).toContain("a#lint");
      const notes = log.mock.calls
        .flat()
        .filter((line) => String(line).includes("Playwright"));
      expect(notes).toEqual([expect.stringContaining("1 Playwright")]);
      expect(notes.join("")).toContain(spec + ":2");
      expect(notes.join("")).not.toContain(label);
    } finally {
      log.mockRestore();
    }
  });

  test("uses the updated test and ignores a copied or still matching label", async () => {
    await browserBase();
    await put(source, 'export const text = "Permanent";');
    await put(
      "packages/a/src/moved.ts",
      'export const text = "Keep for good instead";',
    );
    const log = vi.spyOn(console, "log");
    try {
      await gates(() => []);
      await put("packages/a/src/moved.ts", "export {};");
      await put(
        spec,
        'test("reader", async () => { await page.getByRole("button", { name: "Permanent" }).click(); });',
      );
      await gates(() => []);
      expect(log).not.toHaveBeenCalledWith(
        expect.stringContaining("Playwright"),
      );
    } finally {
      log.mockRestore();
    }
  });
});

const playwrightPins = "ci/scripts/images/update-ci-image-pin.test.ts";

test("selects the Playwright pin contract once for each promotion input", () => {
  const inputs = [
    playwrightPins,
    "ci/scripts/images/update-ci-image-pin-core.ts",
    "ci/ci-playwright/PACKAGE_VERSION",
  ];
  for (const file of inputs)
    expect(contractTestsFor([file])).toEqual([playwrightPins]);
  expect(contractTestsFor(inputs)).toEqual([playwrightPins]);
  const both = [TOOLCHAIN_TEST, playwrightPins];
  expect(contractTestsFor(["package.json"])).toEqual(both);
  expect(contractTestsFor([...inputs, "package.json"])).toEqual(both);
  expect(contractFix(playwrightPins)).toBe(
    "cd scripts && bun --no-install --bun vitest --config ../vitest.config.ts run ../ci/scripts/images/update-ci-image-pin.test.ts",
  );
});

describe("image selector contracts", () => {
  test.each([
    "packages/media/Dockerfile",
    "ci/application-image-smoke.Dockerfile",
    "ci/scripts/selectors/select-image-targets-inputs.ts",
    "ci/scripts/selectors/select-image-targets.test.ts",
    "ci/scripts/images/bake/config.ts",
    "ci/scripts/images/image-targets.ts",
    "packages/ops-model/src/image-targets.json",
    "packages/ops-model/src/images/image-targets.ts",
    "packages/ops-model/src/images/image-selection-lockfile.ts",
  ])("recognizes %s", (file) => {
    expect(affectsImageSelectors(file)).toBe(true);
  });

  test("runs no contracts for unrelated source and dependency edits", async () => {
    await put("bun.lock", "{}");
    await put("packages/a/source.ts", "export {};");
    await put("ci/scripts/selectors/ci-changed.ts", "export {};");
    const { seen } = await gates(() => []);
    expect(seen[0]?.tasks.filter((task) => CONTRACT_TESTS.has(task))).toEqual(
      [],
    );
  });

  test("compares only failing contracts present on main", async () => {
    const existing = "ci/scripts/selectors/select-image-targets.test.ts";
    const added =
      "ci/scripts/selectors/select-image-targets-dockerfiles.test.ts";
    await put(existing, "base");
    await commit("older selector tests");
    await repo.git(["push", "--quiet", "origin", "HEAD:main"]);
    await put(added, "new");
    await put("packages/a/Dockerfile", "FROM scratch");
    const { code, seen } = await gates(() => [existing, added]);
    expect(code).toBe(1);
    expect(seen[0]?.tasks.filter((task) => SELECTOR_TESTS.has(task))).toEqual([
      existing,
      added,
    ]);
    expect(seen[1]?.tasks).toEqual([existing]);
    const inherited = await gates(() => [existing]);
    expect(inherited.code).toBe(0);
    expect(inherited.seen[1]?.tasks).toEqual([existing]);
  });
});

describe("script coverage at submit", () => {
  const task = "//#script-coverage";
  const list = "scripts/checks/script-coverage/uncovered-tests.txt";
  const testPath = "scripts/lib/consumer.test.ts";
  const excluded =
    "scripts/lib/eligibility.test.ts: exercises the complete release process";
  const load = 'import { check } from "./eligibility.ts";';

  test("judges the merged imports and only blocks coverage failures introduced by the change", async () => {
    await put(list, excluded);
    await put("scripts/lib/eligibility.ts", "export const check = true;");
    await commit("release classifier");
    await repo.git(["push", "--quiet", "origin", "HEAD:main"]);
    await put(testPath, load);
    const first = await gates(() => [task]);
    expect(first.seen[0]?.tasks.filter((name) => name === task)).toEqual([
      task,
    ]);
    expect(first.seen[1]?.tasks).toEqual([task]);
    expect(first.code).toBe(0);
    let attempts = 0;
    const regression = await gates(() => (attempts++ === 0 ? [task] : []));
    expect(regression.code).toBe(1);
    const windows = await gates(() => [], [], "win32");
    expect(windows.seen[0]?.tasks).not.toContain(task);
    await put(list, "");
    const covered = await gates(() => []);
    expect(covered.seen[0]?.tasks).not.toContain(task);
  });

  test("checks imports in a changed helper but ignores excluded tests and import reformatting", async () => {
    const helper = "scripts/lib/consumer.ts";
    const ignored = "scripts/lib/ignored.test.ts";
    await put(
      list,
      excluded + "\n" + ignored + ": requires external build tools",
    );
    await put(helper, load);
    await commit("existing import");
    await repo.git(["push", "--quiet", "origin", "HEAD:main"]);
    await put(helper, load.replace("check", "check as verify"));
    await put(ignored, load);
    await put(testPath, 'import "./consumer.ts";');
    const retained = await gates(() => []);
    expect(retained.seen[0]?.tasks).not.toContain(task);
    await put(
      "ci/scripts/read.ts",
      'export { check } from "../../scripts/lib/eligibility.ts";',
    );
    const added = await gates(() => [], [], "darwin");
    expect(added.seen[0]?.tasks).toContain(task);
  });

  test("judges a dynamic import moved into a covered test on the pinned tree", async () => {
    const ignored = "scripts/lib/ignored.test.ts";
    const dynamic = 'await import("./eligibility.ts");';
    await put(list, excluded + "\n" + ignored + ": requires external tools");
    await put(ignored, dynamic);
    await commit("only the excluded test loads the classifier");
    const base = await gitText(repo.directory, ["rev-parse", "HEAD"]);
    await put(ignored, "export {};");
    await put(testPath, dynamic);
    await commit("move import into the coverage run");
    await put(testPath, "");
    await put(list, "");
    expect(
      await scriptCoverageTasks(
        repo.directory,
        base,
        [ignored, testPath],
        "linux",
      ),
    ).toEqual([task]);
  });

  test.each([
    'await import(/* delayed */ "./eligibility.ts");',
    'await import(\n  "./eligibility.ts"\n);',
  ])("checks a commented or split dynamic import in %s", async (source) => {
    await put(list, excluded);
    await commit("coverage selection");
    const base = await gitText(repo.directory, ["rev-parse", "HEAD"]);
    await put(testPath, source);
    await commit("load the classifier");
    expect(
      await scriptCoverageTasks(repo.directory, base, [testPath], "linux"),
    ).toEqual([task]);
  });

  test.each([
    'import type { Check } from "./eligibility.ts";',
    'import type {\n  Check,\n} from "./eligibility.ts";',
    'import { type Check, type Result } from "./eligibility.ts";',
  ])("detects runtime use replacing %s", async (typeOnly) => {
    await put(list, excluded);
    await commit("coverage selection");
    const base = await gitText(repo.directory, ["rev-parse", "HEAD"]);
    const scan = (from: string) =>
      scriptCoverageTasks(repo.directory, from, [testPath], "linux");
    await put(testPath, typeOnly);
    await commit("type only");
    expect(await scan(base)).toEqual([]);
    const types = await gitText(repo.directory, ["rev-parse", "HEAD"]);
    await put(testPath, typeOnly.replace("type ", ""));
    await commit("replace a type with a runtime edge");
    expect(await scan(types)).toEqual([task]);
  });

  test("leaves broad changes to Verify", async () => {
    await put(list, excluded);
    await commit("coverage selection");
    const base = await gitText(repo.directory, ["rev-parse", "HEAD"]);
    const scan = (paths: string[]) =>
      scriptCoverageTasks(repo.directory, base, paths, "darwin");
    const fixture = "// fixture\n".repeat(4095) + load;
    await put(testPath, fixture);
    await commit("at the line limit");
    expect(await scan([testPath])).toEqual([task]);
    const files = Array.from(
      { length: 64 },
      (_, i) => `scripts/lib/${String(i)}.ts`,
    );
    expect(await scan([testPath, ...files])).toEqual([]);
    await put(testPath, "// another line\n" + fixture);
    await commit("over the line limit");
    expect(await scan([testPath])).toEqual([]);
  });

  test("checks new sibling imports in direct scripts dependencies without a scripts edit", async () => {
    const manifest = "scripts/package.json";
    const dependency = { "@shepherdjerred/a": "workspace:*" };
    const importer = "packages/a/src/measure.ts";
    const sibling = "packages/a/src/astro.ts";
    const paths = [importer, sibling];
    await put(manifest, JSON.stringify({ devDependencies: dependency }));
    await commit("declare the workspace");
    const empty = await gitText(repo.directory, ["rev-parse", "HEAD"]);
    await put(importer, "export {};");
    await commit("scripts use the workspace");
    const base = await gitText(repo.directory, ["rev-parse", "HEAD"]);
    const scan = () =>
      scriptCoverageTasks(repo.directory, base, paths, "linux");
    await put(sibling, "export const measure = 1;");
    await put(importer, 'import "#src/other.ts";');
    await commit("unrelated sibling");
    expect(await scan()).toEqual([]);
    await put(importer, 'import { measure } from "#src/astro.ts";');
    await commit("load new code through a workspace alias");
    await put(manifest, "{}");
    expect(await scan()).toEqual([task]);
    // Neither file was loaded if the importer is also new.
    expect(
      await scriptCoverageTasks(repo.directory, empty, paths, "linux"),
    ).toEqual([]);
    await commit("workspace is no longer a scripts dependency");
    expect(await scan()).toEqual([]);
    await put(manifest, JSON.stringify({ dependencies: dependency }));
    await put(importer, 'export { measure } from "./astro.ts";');
    await commit("same edge via a relative import");
    expect(await scan()).toEqual([task]);
  });

  test("checks dotted sibling names but excludes package tests", async () => {
    await put(
      "scripts/package.json",
      JSON.stringify({
        dependencies: { "@shepherdjerred/a": "workspace:*" },
      }),
    );
    const importer = "packages/a/src/host.node.ts";
    const testFile = "packages/a/src/host.test.ts";
    const sibling = "packages/a/src/worker.generated.ts";
    await put(importer, "export {};");
    await put(testFile, "export {};");
    await commit("an importer and its own test");
    const base = await gitText(repo.directory, ["rev-parse", "HEAD"]);
    const paths = [importer, testFile, sibling];
    const scan = () =>
      scriptCoverageTasks(repo.directory, base, paths, "darwin");
    await put(sibling, "export {};");
    await put(testFile, 'import "./worker.generated.ts";');
    await commit("only the workspace test uses the sibling");
    expect(await scan()).toEqual([]);
    await put(importer, 'import "#src/worker.generated.ts";');
    await commit("production code loads the sibling");
    expect(await scan()).toEqual([task]);
  });
});

describe("flag deployment contract", () => {
  const source = "packages/feature-flags/src/deployments.ts";
  const contract = "packages/feature-flags/src/deployments.test.ts";
  const cdk = "packages/homelab/src/cdk8s";
  const environments = `${cdk}/src/resources/flags/feature-flag-environments.test.ts`;

  test("checks the deployment list and its chart consumers once each", () => {
    expect(contractTestsFor([source])).toEqual([contract, environments]);
    expect(
      contractTestsFor([
        source,
        contract,
        environments,
        `${cdk}/src/setup-charts.ts`,
      ]),
    ).toEqual([contract, ...CHART_TESTS, environments]);
  });

  test("selects a changed test alone in its own workspace", () => {
    expect(contractTestsFor([contract])).toEqual([contract]);
    expect(contractTestsFor([environments])).toEqual([environments]);
    expect(contractFix(contract)).toBe(
      "cd packages/feature-flags && bun run test src/deployments.test.ts",
    );
    expect(contractFix(environments)).toBe(
      `cd ${cdk} && bun run test src/resources/flags/feature-flag-environments.test.ts`,
    );
  });

  test("keeps inventory changes separate from deployment checks", () => {
    const inventory = "packages/feature-flags/src/managed-flag-inventory.json";
    const reader = "packages/feature-flags/src/managed-flag-inventory.test.ts";
    expect(contractTestsFor([inventory])).toEqual([reader]);
    expect(contractTestsFor([inventory, source])).toEqual([
      contract,
      reader,
      environments,
    ]);
  });

  test("ignores generated schemas and unrelated chart sources", () => {
    expect(
      contractTestsFor([
        "packages/feature-flags/src/managed-flag-inventory.schema.json",
        "packages/feature-flags/src/flag-value-schemas.generated.json",
        `${cdk}/src/resources/flags/ingress.ts`,
      ]),
    ).toEqual([]);
  });
});

describe("resource chart contracts", () => {
  const cdk = "packages/homelab/src/cdk8s";
  test("checks only the matching flat or nested chart for each entrypoint", () => {
    const charts = `${cdk}/src/cdk8s-charts`;
    const resources = `${cdk}/src/resources`;
    const flags = `${charts}/flags.test.ts`;
    const finance = `${charts}/finance/index.test.ts`;
    expect(contractTestsFor([`${resources}/flags/index.ts`])).toEqual([flags]);
    expect(contractTestsFor([`${resources}/finance/index.ts`])).toEqual([
      finance,
    ]);
    expect(contractTestsFor([flags])).toEqual([flags]);
    expect(
      contractTestsFor([
        `${resources}/flags/index.ts`,
        `${resources}/finance/index.ts`,
        finance,
        `${cdk}/src/setup-charts.ts`,
      ]),
    ).toEqual([...CHART_TESTS, finance, flags]);
    expect(contractFix(flags)).toBe(
      `cd ${cdk} && bun run test src/cdk8s-charts/flags.test.ts`,
    );
    expect(
      contractTestsFor([
        `${resources}/finance/collector.ts`,
        `${resources}/other/flags/index.ts`,
        `${resources}/unmatched/index.ts`,
      ]),
    ).toEqual([]);
  });
});

describe("managed flag, Storm Stats and Herdr contracts", () => {
  const vitest =
    "--no-install --bun vitest --config ../../vitest.config.ts run";
  const spaces = "private_dot_config/herdr-app/mods/my-spaces";

  test.each([
    [
      "packages/feature-flags",
      "src/managed-flag-inventory.test.ts",
      "run test",
      [
        "src/managed-flag-inventory.json",
        "src/managed-flag-inventory.ts",
        "src/retired-flag-declarations.ts",
        "src/managed-flag-keys.generated.ts",
        "scripts/generate-flag-types.ts",
      ],
    ],
    [
      "packages/storm-stats",
      "src/server/new-player-journey.test.ts",
      vitest,
      [
        "src/server/schema.ts",
        "src/server/ingest/batch.ts",
        "src/server/connection/reports.ts",
      ],
    ],
    [
      "packages/dotfiles",
      "scripts/herdr-exhausted.test.ts",
      vitest,
      [`${spaces}/git.js`, `${spaces}/main.js`],
    ],
  ] as const)("runs only the named test in %s", (cwd, file, runner, inputs) => {
    const contract = `${cwd}/${file}`;
    const paths = [file, ...inputs].map((input) => `${cwd}/${input}`);
    for (const changed of paths)
      expect(contractTestsFor([changed])).toEqual([contract]);
    expect(contractTestsFor(paths)).toEqual([contract]);
    expect(contractFix(contract)).toBe(`cd ${cwd} && bun ${runner} ${file}`);
  });

  test("ignores adjacent files and matching names outside each workspace", () => {
    expect(
      contractTestsFor([
        "packages/other/src/managed-flag-inventory.json",
        "packages/storm-stats/src/server/connection/reports.test.ts",
        "packages/other/src/server/ingest/batch.ts",
        `packages/dotfiles/${spaces}/initiator.js`,
        "packages/dotfiles/private_dot_config/herdr-app/mods/my-worktree/main.js",
      ]),
    ).toEqual([]);
  });
});

test("runs the reporting contract once for CDK test dependencies", () => {
  const graph = "packages/homelab/src/cdk8s/turbo.json";
  const reporting = "scripts/ci/ci-reporting.test.ts";
  const homelab = "packages/homelab/ci-tests.json";
  const nested = "packages/homelab/src/cdk8s/ci-tests.json";
  const roots = new Set(["packages/homelab", "packages/homelab/src/cdk8s"]);
  expect(contractTestsFor([homelab], roots)).toEqual([reporting]);
  expect(contractTestsFor([nested, graph, homelab], roots)).toEqual([
    reporting,
  ]);
  expect(contractTestsFor(["docs/ci-tests.json"], roots)).toEqual([]);
  expect(contractTestsFor([graph])).toEqual([reporting]);
  expect(contractTestsFor([graph, reporting])).toEqual([reporting]);
  expect(contractTestsFor(["packages/another/turbo.json"])).toEqual([]);
  expect(contractTestsFor(["packages/homelab/src/cdk8s/src/app.ts"])).toEqual(
    [],
  );
});

describe("Renovate catalog contracts", () => {
  const catalog = "packages/version-catalog/src/catalog.json";
  const mirrored = "scripts/renovate-mirrored-pins.test.ts";
  const config = "scripts/renovate-config.test.ts";
  const pins = [mirrored, config, "scripts/renovate-catalog-special.test.ts"];

  test("selects only the pin contracts for their inputs and tests", () => {
    for (const file of [catalog, "renovate.json", ...pins]) {
      expect(contractTestsFor([file])).toEqual(pins);
    }
    expect(contractTestsFor(["scripts/renovate-dotfiles.test.ts"])).toEqual([]);
    expect(contractFix(config)).toContain(
      "--exclude=checks/deps/renovate-config.test.ts",
    );
    expect(contractFix(mirrored)).toBe(
      "cd scripts && bun --no-install --bun vitest --config ../vitest.config.ts run renovate-mirrored-pins.test.ts",
    );
  });

  test("runs mixed image and catalog checks in one scripts process", async () => {
    const tasks = contractTestsFor(["Dockerfile", catalog, "renovate.json"]);
    expect(tasks).toEqual([...SELECTOR_TESTS, ...pins]);
    for (const file of tasks) await put(file, "");
    const bin = "node_modules/.bin/vitest";
    await put(
      bin,
      `#!/usr/bin/env bun
import { appendFile } from "node:fs/promises";
import { resolve } from "node:path";
const args = Bun.argv.slice(2);
const report = args.find(arg => arg.startsWith("--outputFile.json=")).split("=")[1];
const testResults = args.filter(arg => !arg.startsWith("--") && arg.endsWith(".test.ts")).map(file => ({
  name: resolve(file), status: file === "renovate-mirrored-pins.test.ts" ? "failed" : "passed",
}));
await appendFile("runs", Bun.env.CI_CHANGED_BASE + "\\n");
await Bun.write(report, JSON.stringify({ testResults }));
process.exitCode = 1;
`,
    );
    await chmod(path.join(repo.directory, bin), 0o755);
    expect(await failedContractTests(repo.directory, "base", tasks)).toEqual([
      mirrored,
    ]);
    expect(
      await readFile(path.join(repo.directory, "scripts/runs"), "utf8"),
    ).toBe("base\n");
  });

  test("compares failing pin files individually on main", async () => {
    for (const file of pins) await put(file, "test");
    await commit("catalog contracts");
    await repo.git(["push", "--quiet", "origin", "HEAD:main"]);
    await put(catalog, "{}");
    let first = true;
    const { code, seen } = await gates(() => {
      const failures = first ? [mirrored, config] : [config];
      first = false;
      return failures;
    });
    expect(code).toBe(1);
    expect(seen[1]?.tasks).toEqual([mirrored, config]);
  });
});

describe("image ownership contracts", () => {
  const catalog = "packages/ops-model/src/catalog.test.ts";
  const view = "packages/ops-model/src/delivery-catalog/ops-view.test.ts";
  const services = "packages/ops-model/services.json";
  const document = "packages/ops-model/catalog-document.json";
  const registry = "packages/version-catalog/src/image-registry.json";
  const exemptions = "scripts/checks/service-registration-exemptions.json";

  test("checks the readers of each catalog alongside chart inventories", () => {
    expect(contractTestsFor([services])).toEqual([
      ...CHART_TESTS,
      catalog,
      view,
    ]);
    expect(contractTestsFor([document])).toEqual([...CHART_TESTS, view]);
    expect(
      contractTestsFor([services, document, registry, exemptions]),
    ).toEqual([...CHART_TESTS, catalog, view]);
  });

  test.each([registry, exemptions])("checks both owners for %s", (file) => {
    expect(contractTestsFor([file])).toEqual([catalog, view]);
  });

  test("runs each contract independently without selecting adjacent files", () => {
    expect(contractTestsFor([catalog])).toEqual([catalog]);
    expect(contractTestsFor([view])).toEqual([view]);
    expect(
      contractTestsFor([
        "packages/ops-model/services.schema.json",
        "packages/ops-model/src/image-targets.json",
        "scripts/checks/service-registration.ts",
        "packages/other/services.json",
      ]),
    ).toEqual([...SELECTOR_TESTS]);
  });
});

describe("chart inventory contracts", () => {
  const cdk = "packages/homelab/src/cdk8s";
  const cluster = `${cdk}/src/cluster-baseline.test.ts`;
  const catalog = `${cdk}/src/catalog/catalog-inventory.test.ts`;

  test("checks service activation policies once alongside the inventories", () => {
    const registrations = "packages/delivery/registrations";
    const environment = `${registrations}/ordinary/finance/environment.json`;
    const fleet = `${cdk}/src/fleet-policy/fleet-policy.test.ts`;
    const policies = [
      `${cdk}/src/platform-model/rendered-on-both-sides.test.ts`,
      fleet,
      `${cdk}/src/backup-policy/pvc-backup-policy.test.ts`,
    ];
    expect(contractTestsFor([environment])).toEqual(policies);
    expect(
      contractTestsFor([
        environment,
        `${registrations}/ordinary/another-service/environment.json`,
        `${registrations}/v2/argocd/prod/configuration.json`,
        "packages/homelab/src/tofu/google/main.tf.json",
        fleet,
      ]),
    ).toEqual([cluster, catalog, ...policies]);
    expect(contractFix(fleet)).toBe(
      `cd ${cdk} && bun run test src/fleet-policy/fleet-policy.test.ts`,
    );
  });

  test("checks only the platform model for committed OpenTofu stacks", () => {
    const tofu = "packages/homelab/src/tofu";
    expect(
      contractTestsFor([
        `${tofu}/google/main.tf.json`,
        `${tofu}/cloudflare/main.tf.json`,
      ]),
    ).toEqual([`${cdk}/src/platform-model/rendered-on-both-sides.test.ts`]);
    expect(
      contractTestsFor([
        `${tofu}/google/fixtures/main.tf.json`,
        `${tofu}/google/.terraform.lock.hcl`,
        "packages/homelab-cdktn/src/stacks/google.ts",
      ]),
    ).toEqual([]);
  });

  test("checks Home Assistant coverage once for workflow and registry changes", () => {
    const workflows = "packages/temporal/src/workflows/ha";
    const rules = `${cdk}/src/resources/monitoring/monitoring/rules/homeassistant`;
    const alert = `${rules}.test.ts`;
    const config = `${cdk}/config/homeassistant/configuration.yaml`;
    const source = `${workflows}/climate-apply.ts`;
    for (const file of [source, `${rules}.ts`, alert, config]) {
      expect(contractTestsFor([file])).toEqual([alert]);
    }
    expect(contractTestsFor([source, alert, config])).toEqual([alert]);
    expect(
      contractTestsFor([
        `${workflows}/climate-control.test.ts`,
        `${workflows}/fixtures/other.ts`,
        `${workflows}/policy.json`,
      ]),
    ).toEqual([]);
  });

  test("ignores unrelated pipeline and nested environment files", () => {
    const ordinary = "packages/delivery/registrations/ordinary";
    expect(
      contractTestsFor([
        `${ordinary}/finance/pipeline.json`,
        `${ordinary}/finance/fixtures/environment.json`,
      ]),
    ).toEqual([]);
  });

  test.each([
    `${cdk}/src/setup-charts.ts`,
    `${cdk}/src/release-configuration.ts`,
    `${cdk}/src/catalog/catalog-values.ts`,
    `${cdk}/src/resources/argo-applications/games/minecraft-tsmc.ts`,
    `${cdk}/src/resources/cluster-baseline/platform.ts`,
    "packages/delivery/registrations/v2/example/recipe.json",
    cluster,
    catalog,
  ])("selects exactly the two inventory tests for %s", (file) => {
    expect(contractTestsFor([file])).toEqual([cluster, catalog]);
  });

  test("selects each suite once for overlapping changes", () => {
    expect(
      contractTestsFor(["Dockerfile", cluster, catalog, "ci/Dockerfile"]),
    ).toEqual([...SELECTOR_TESTS, ...CHART_TESTS]);
    expect(contractFix(cluster)).toBe(
      `cd ${cdk} && bun run test src/cluster-baseline.test.ts`,
    );
  });

  test("an existing chart failure does not excuse a new catalog failure", async () => {
    await put(cluster, "existing");
    await put(catalog, "new");
    await commit("chart tests");
    await repo.git(["push", "--quiet", "origin", "HEAD:main"]);
    await put(`${cdk}/src/resources/cluster-baseline/platform.ts`, "change");
    let calls = 0;
    const { code, seen } = await gates(() =>
      ++calls === 1 ? [cluster, catalog] : [cluster],
    );
    expect(code).toBe(1);
    expect(seen[1]?.tasks).toEqual([cluster, catalog]);
  });
});

describe("Delivery worker and Scout test group contracts", () => {
  const cdk = "packages/homelab/src/cdk8s";
  const backend = "packages/scout-for-lol/packages/backend";
  const registration = `${cdk}/src/resources/delivery/ordinary-registrations.test.ts`;
  const partition = `${backend}/scripts/ci-test-groups.test.ts`;
  const reporting = "scripts/ci/ci-reporting.test.ts";

  test.each([
    [`${cdk}/src/resources/delivery/workflow-worker.ts`, registration],
    [
      `${cdk}/src/cdk8s-charts/platform/delivery-control-plane.ts`,
      registration,
    ],
    [`${backend}/turbo.json`, partition],
    [`${backend}/package.json`, partition],
  ] as const)("selects only the contract for %s", (file, expected) => {
    expect(contractTestsFor([file])).toEqual([expected]);
  });

  test("runs each changed contract once in its own package", () => {
    expect(contractTestsFor([`${backend}/ci-tests.json`])).toEqual([
      reporting,
      partition,
    ]);
    expect(
      contractTestsFor([registration, partition, `${backend}/ci-tests.json`]),
    ).toEqual([reporting, registration, partition]);
    expect(contractFix(registration)).toBe(
      `cd ${cdk} && bun run test src/resources/delivery/ordinary-registrations.test.ts`,
    );
    expect(contractFix(partition)).toBe(
      `cd ${backend} && bun run test scripts/ci-test-groups.test.ts`,
    );
  });

  test("another manifest runs only the reporting check", () => {
    expect(
      contractTestsFor([
        `${cdk}/src/resources/temporal/workers/workflow-worker.ts`,
        `${backend}/src/lib/subscription/add.ts`,
        "packages/scout-for-lol/packages/app/ci-tests.json",
        "bun.lock",
      ]),
    ).toEqual([reporting]);
  });
});

test("runs the schedule timeouts and Hub conformance contracts once per affected workspace", () => {
  const temporal = "packages/temporal";
  const schedules = `${temporal}/src/schedules`;
  const timeout = `${schedules}/timeouts/schedule-timeouts.test.ts`;
  const hub = "packages/alert-dashboard";
  const conformance = `${hub}/src/client/conformance.test.ts`;
  const inputs = [
    `${schedules}/monarch-export-schedule.ts`,
    `${schedules}/schedule-definitions-early.ts`,
    `${schedules}/maintenance/index.ts`,
    timeout,
  ];
  const client = [
    `${hub}/src/client/routes/queue.tsx`,
    `${hub}/src/styles/app.css`,
    `${hub}/src/modules/inbox/index.ts`,
    `${hub}/src/client/conformance-allowlist.json`,
    `${hub}/index.html`,
    conformance,
  ];
  for (const file of inputs)
    expect(contractTestsFor([file])).toEqual([timeout]);
  for (const file of client)
    expect(contractTestsFor([file])).toEqual([conformance]);
  const combined = [...inputs, ...client];
  expect(contractTestsFor(combined)).toEqual([timeout, conformance]);
  expect(contractTestsFor(combined, new Set([temporal]))).toEqual([timeout]);
  expect(contractTestsFor(combined, new Set([hub]))).toEqual([conformance]);
  expect(
    contractTestsFor([
      `${schedules}/maintenance/index.test.ts`,
      `${schedules}/README.md`,
      `${temporal}/src/schedules-old/index.ts`,
      `${temporal}/src/workflows/index.ts`,
      `${hub}/src/client/app.test.tsx`,
      `${hub}/src/client/fixtures/queue.tsx`,
      `${hub}/src/client/routes.d.ts`,
      `${hub}/src/server/index.ts`,
      `${hub}/src/modules-old/index.ts`,
    ]),
  ).toEqual([]);
  const runner =
    "bun --no-install --bun vitest --config ../../vitest.config.ts run";
  expect(contractFix(timeout)).toBe(
    `cd ${temporal} && ${runner} src/schedules/timeouts/schedule-timeouts.test.ts`,
  );
  expect(contractFix(conformance)).toBe(
    `cd ${hub} && ${runner} src/client/conformance.test.ts`,
  );
});

describe("schema and split lint selection", () => {
  test("blocks a new schema failure independently of one inherited from main", async () => {
    await put("packages/a/old.prisma", "base\n");
    await commit("base schema");
    await repo.git(["push", "--quiet", "origin", "HEAD:main"]);
    await put("packages/a/old.prisma", "changed\n");
    await put(" new.prisma", "added\n");
    const old = 'prisma:"packages/a/old.prisma"';
    const added = 'prisma:" new.prisma"';
    let calls = 0;
    const { code, seen } = await gates(() =>
      ++calls === 1 ? [added, old] : [old],
    );
    expect(code).toBe(1);
    expect(seen[1]?.tasks).toEqual([added, old]);
    expect(seen[0]?.tasks).not.toContain("a#lint");
  });

  test("selects the split TypeScript lint script without starting the JVM", async () => {
    await put(
      "packages/a/package.json",
      JSON.stringify({
        name: "a",
        scripts: { "lint:ts": "true", "lint:jvm": "true" },
      }),
    );
    await commit("split lint");
    await repo.git(["push", "--quiet", "origin", "HEAD:main"]);
    await put("packages/a/source.ts", "export {};\n");
    const { code, seen } = await gates(() => ["a#lint:ts"]);
    expect(code).toBe(0);
    expect(seen[0]?.tasks.filter((task) => task.startsWith("a#"))).toEqual([
      "a#lint:ts",
    ]);
    expect(seen[1]?.tasks).toEqual(["a#lint:ts"]);
  });

  test("does not ask main for a newly introduced split lint script", async () => {
    await put(
      "packages/a/package.json",
      JSON.stringify({
        name: "a",
        scripts: { "lint:ts": "false" },
      }),
    );
    const { code, seen } = await gates(() => ["a#lint:ts"]);
    expect(code).toBe(1);
    expect(seen).toHaveLength(1);
  });
});

describe("main", () => {
  test("compares ShellCheck failures by path and ignores unrelated names", async () => {
    await put("old.sh", "#!/bin/sh\ncp -r src dst\n");
    await commit("old warning");
    await repo.git(["push", "--quiet", "origin", "HEAD:main"]);
    await put("old.sh", "#!/bin/sh\ncp -r src dst2\n");
    await put("new.sh", "#!/bin/sh\ncp -r src dst\n");
    await put(".gitignore", "tmp/\n");
    await put("file.unknown", "#!/bin/sh\n");
    await put("packages/x/archive/test.sh", "ignored\n");
    const existing = 'shellcheck:"old.sh"';
    const added = 'shellcheck:"new.sh"';
    let first = true;
    const { code, seen } = await gates(() => {
      const failures = first ? [existing, added] : [existing];
      first = false;
      return failures;
    });
    expect(
      seen[0]?.tasks.filter((task) => task.startsWith("shellcheck:")),
    ).toEqual([added, existing]);
    expect(seen[1]?.tasks).toEqual([existing, added]);
    expect(code).toBe(1);
  });

  test("blocks a new formatting failure in an extensionless agent wrapper", async () => {
    await put(
      "packages/dotfiles/dot_local/share/agent-bin/executable_agy",
      "#!/bin/sh\necho   hi\n",
    );
    let calls = 0;
    const { code, seen } = await gates(() =>
      ++calls === 1 ? ["//#shfmt"] : [],
    );
    expect(code).toBe(1);
    expect(seen[1]?.tasks).toEqual(["//#shfmt"]);
    const windows = await gates(() => [], [], "win32");
    expect(windows.seen[0]?.tasks).not.toContain("//#shfmt");
  });

  test.each([
    ["bin/déployer", "#!/usr/bin/env bash\n"],
    ["bin/fish-tool", "#!/usr/bin/env fish\n"],
    ["config.fish", "echo hi\n"],
    ["dot_zshrc", "export A=1\n"],
  ])("checks shell formatting for %s on macOS", async (file, source) => {
    await put(file, source);
    const { seen } = await gates(() => [], [], "darwin");
    expect(seen[0]?.tasks).toContain("//#shfmt");
  });

  test("ignores deleted, vendored and unrelated scripts for shell formatting", async () => {
    await put("tool", "#!/bin/sh\n");
    await commit("add tool");
    await repo.git(["push", "--quiet", "origin", "HEAD:main"]);
    await rm(path.join(repo.directory, "tool"));
    await put("bin/unrelated", "#!/usr/bin/env bun\n");
    await put("packages/dotfiles/dot_agents/skills/a/run.sh", "echo hi\n");
    const { seen } = await gates(() => []);
    expect(seen[0]?.tasks).not.toContain("//#shfmt");
  });

  test.each([
    ['const path = "packages/version-catalog/src/catalog.json"', true],
    ['path.resolve(import.meta.dir, "../b/data.json")', true],
    ['new URL("../b/data.json", import.meta.url)', true],
    ['new URL("./data.json", import.meta.url)', false],
    ['// "packages/version-catalog/src/catalog.json"', false],
    ['import "@demo/another"', false],
  ])(
    "selects the reader check for direct test paths in %s",
    async (text, selected) => {
      await put("packages/a/report.test.ts", text);
      const { seen } = await gates(() => []);
      expect(seen[0]?.tasks.includes(READER_CHECK)).toBe(selected);
    },
  );

  test("an unchanged test read and a new owner-local path do not rerun the inventory", async () => {
    const file = "packages/a/report.test.ts";
    const initial = 'new URL("../b/data.json", import.meta.url)';
    await put(file, initial);
    await commit("already read by main");
    await repo.git(["push", "--quiet", "origin", "HEAD:main"]);
    await put(file, initial + '\nnew URL("./data.json", import.meta.url)');
    const { seen } = await gates(() => []);
    expect(seen[0]?.tasks).not.toContain(READER_CHECK);
  });

  test.each([
    "turbo.json",
    "turbo.jsonc",
    "packages/a/turbo.json",
    "packages/a/turbo.jsonc",
    "scripts/ci/undeclared-readers.ts",
    "scripts/checks/turbo/known-undeclared-reads.json",
  ])("checks readers for changes to %s", async (file) => {
    await put(file, "{}");
    const { seen } = await gates(() => []);
    expect(seen[0]?.tasks).toContain(READER_CHECK);
  });

  test.each([
    {
      file: "package.json",
      manifest: {
        workspaces: ["packages/a"],
        dependencies: { a: "workspace:*" },
      },
    },
    {
      file: "packages/a/package.json",
      manifest: { name: "a", scripts: { lint: "true", build: "true" } },
    },
  ])(
    "checks readers and Playwright pins when $file changes the workspace or task graph",
    async ({ file, manifest }) => {
      await put(file, JSON.stringify(manifest));
      const { seen } = await gates(() => []);
      expect(seen[0]?.tasks).toContain(READER_CHECK);
      expect(seen[0]?.tasks).toContain(playwrightPins);
    },
  );

  test("ordinary changes and nested fixtures skip reader and Playwright pin checks", async () => {
    await put("packages/a/source.ts", "export {};");
    await put("packages/a/fixtures/turbo.json", "{}");
    await put("packages/a/fixtures/package.json", "{}");
    const { seen } = await gates(() => []);
    expect(seen[0]?.tasks).not.toContain(READER_CHECK);
    expect(seen[0]?.tasks).not.toContain(playwrightPins);
    expect(seen[0]?.tasks).not.toContain("scripts/ci/verify/toolchain.test.ts");
    expect(seen[0]?.tasks).toContain("a#lint");
  });
});

describe("workspace input checks", () => {
  test.each([
    "package.json",
    "packages/a/ci-tests.json",
    "packages/a/turbo.json",
    ".mise.toml",
  ])(
    "checks scoped tool consumers on %s without running Knip on old packages",
    async (file) => {
      await put(
        file,
        file === "package.json"
          ? JSON.stringify({ private: true, workspaces: ["packages/a"] })
          : "{}",
      );
      const { seen } = await gates(() => []);
      expect(seen[0]?.tasks).toContain("scripts/ci/verify/toolchain.test.ts");
      expect(seen[0]?.tasks.some((task) => task.startsWith("knip:"))).toBe(
        false,
      );
    },
  );

  test.each([true, false])(
    "compares the exact unused file on main when a consumer disappears (inherited %s)",
    async (inherited) => {
      const file = "packages/a/collector.ts";
      const consumer = "packages/a/consumer.ts";
      await put(file, "export const collector = 1;\n");
      await put(consumer, 'import "./collector.ts";\n');
      await commit("use collector");
      await repo.git(["push", "--quiet", "origin", "HEAD:main"]);
      await put(consumer, "export {};\n");
      const task = scopedKnipTask({ directory: "packages/a", file });
      let calls = 0;
      const { code, seen } = await gates(() =>
        inherited || ++calls === 1 ? [task] : [],
      );
      expect(seen[0]?.tasks).toContain(task);
      expect(seen[1]?.tasks).toEqual([task]);
      expect(code).toBe(inherited ? 0 : 1);
    },
  );

  test("checks a newly declared dependency against its own finding on main", async () => {
    await put(
      "packages/a/package.json",
      JSON.stringify({
        name: "a",
        dependencies: {
          "@sentry/browser": "^11.18.0",
          "@sentry/bun": "^11.18.0",
        },
      }),
    );
    await put("packages/a/usage.ts", 'import "@sentry/bun";\n');
    const task =
      'knip-dependency:{"directory":"packages/a","name":"@sentry/browser"}';
    let calls = 0;
    const { code, seen } = await gates(() => (++calls === 1 ? [task] : []));
    expect(
      seen[0]?.tasks.filter((id) => id.startsWith("knip-dependency:")),
    ).toEqual([task]);
    expect(seen[1]?.tasks).toEqual([task]);
    expect(code).toBe(1);
  });

  test("only checks newly registered manifests and never runs them against main", async () => {
    await put(
      "package.json",
      JSON.stringify({
        workspaces: ["packages/a", "packages/b", "packages/a/nested"],
      }),
    );
    await put(
      "packages/a/package.json",
      JSON.stringify({ name: "a", private: true }),
    );
    await put("packages/a/fixture/package.json", "{}");
    await put("packages/b/package.json", JSON.stringify({ name: "b" }));
    await put(
      "packages/a/nested/package.json",
      JSON.stringify({ name: "nested" }),
    );
    const taskId = 'knip:["packages/b","packages/a/nested"]';
    const { code, seen } = await gates(() => [taskId]);
    expect(code).toBe(1);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.tasks.filter((task) => task.startsWith("knip:"))).toEqual([
      taskId,
    ]);
    expect(
      seen[0]?.tasks.filter(
        (task) => task === "scripts/ci/verify/toolchain.test.ts",
      ),
    ).toHaveLength(1);
  });
});

describe("submission against main", () => {
  test("checks readers once per checkout and only blocks a new failure", async () => {
    await put("turbo.json", "{}");
    await put("packages/a/turbo.json", "{}");
    await put("packages/a/package.json", JSON.stringify({ name: "a" }));
    let calls = 0;
    const { code, seen } = await gates(() =>
      ++calls === 1 ? [READER_CHECK] : [],
    );
    expect(code).toBe(1);
    expect(seen[0]?.tasks.filter((task) => task === READER_CHECK)).toEqual([
      READER_CHECK,
    ]);
    expect(seen[1]?.tasks).toEqual([READER_CHECK]);
    const inherited = await gates(() => [READER_CHECK]);
    expect(inherited.code).toBe(0);
    expect(inherited.seen[1]?.tasks).toEqual([READER_CHECK]);
  });

  test("judges uncommitted and untracked work merged with origin/main", async () => {
    await put("packages/a/branch.ts", "export {};\n");
    await commit("branch");
    await repo.git(["switch", "--quiet", "main"]);
    await put("packages/a/main.ts", "export {};\n");
    await commit("main moves on");
    await repo.git(["push", "--quiet", "origin", "main"]);
    await repo.git(["switch", "--quiet", "feature"]);
    await put("packages/a/new.ts", "export {};\n");

    const { code, seen } = await gates(() => []);

    expect(code).toBe(0);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.files).toEqual(["branch.ts", "main.ts", "new.ts"]);
    expect(seen[0]?.tasks).toContain("//#cap-ratchet");
    expect(seen[0]?.tasks).toContain("//#compliance-check");
    expect(seen[0]?.tasks).toContain("//#mise-lock-sync");
    expect(seen[0]?.tasks).toContain("//#toolchain-version-sync");
    expect(seen[0]?.tasks).toContain("//#check-image-workspace-copies");
    expect(seen[0]?.tasks).toContain("a#lint");
    // The author's index is left as it was.
    expect(await repo.git(["diff", "--cached", "--name-only"])).toBe("");
  });

  test("--ref judges that commit, not the working tree", async () => {
    await put("packages/a/new.ts", "export {};\n");

    const { seen } = await gates(() => [], ["--ref", "feature"]);

    expect(seen[0]?.files).toEqual([]);
    expect(seen[0]?.tasks).not.toContain("a#lint");
  });

  test("blocks a failure main does not have", async () => {
    await put("packages/a/branch.ts", "export {};\n");
    let calls = 0;
    const log = vi.spyOn(console, "log");

    const { code, seen } = await gates(() => {
      calls += 1;
      return calls === 1 ? ["//#cap-ratchet"] : [];
    });

    expect(code).toBe(1);
    expect(seen[1]?.tasks).toEqual(["//#cap-ratchet"]);
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("FAILED //#cap-ratchet\n  fix: bun run cap-"),
    );
    log.mockRestore();
  });

  test("lets through a failure origin/main shares, and reuses the checkout", async () => {
    await put("packages/a/branch.ts", "export {};\n");

    const { code, seen } = await gates(() => ["//#ruff"]);
    const again = await gates(() => []);

    expect(code).toBe(0);
    expect(seen[1]?.files).toEqual([]);
    expect(again.code).toBe(0);
    expect(again.seen[0]?.files).toEqual(["branch.ts"]);
  });

  test("still judges a branch that conflicts with main", async () => {
    await put("packages/a/main.ts", "export const value = 1;\n");
    await commit("branch");
    await repo.git(["switch", "--quiet", "main"]);
    await put("packages/a/main.ts", "export const value = 2;\n");
    await commit("main moves on");
    await repo.git(["push", "--quiet", "origin", "main"]);
    await repo.git(["switch", "--quiet", "feature"]);

    const { code, seen } = await gates(() => ["//#ruff"]);

    expect(code).toBe(1);
    expect(seen).toHaveLength(1);
  });

  test("recovers a checkout that a killed run left locked", async () => {
    await put("packages/a/branch.ts", "export {};\n");
    await gates(() => []);
    const lock = await repo.git(["worktree", "list", "--porcelain"]);
    const tree = lock
      .split("\n")
      .find((line) => line.startsWith("worktree ") && line.endsWith("/tree"))
      ?.slice("worktree ".length);
    if (tree === undefined) throw new Error("no scratch checkout");
    const gitDir = await readFile(path.join(tree, ".git"), "utf8");
    await writeFile(
      path.join(gitDir.replace("gitdir: ", "").trim(), "index.lock"),
      "",
    );

    const { code, seen } = await gates(() => []);

    expect(code).toBe(0);
    expect(seen[0]?.files).toEqual(["branch.ts"]);
  });

  test("removes only the checkouts whose worktree is gone", async () => {
    for (const [name, source] of [
      ["gone", path.join(cacheRoot, "no-such-worktree")],
      ["kept", repo.directory],
    ] as const) {
      await mkdir(path.join(cacheRoot, name));
      await writeFile(path.join(cacheRoot, name, "source.txt"), source);
    }
    await mkdir(path.join(cacheRoot, "unrelated"));

    await gates(() => []);

    const left = await readdir(cacheRoot);
    expect(left).toEqual(expect.arrayContaining(["kept", "unrelated"]));
    expect(left).not.toContain("gone");
  });

  test("rejects arguments it does not know", async () => {
    const { code } = await gates(() => [], ["--skip"]);
    expect(code).toBe(2);
  });
});

describe("failedTasks", () => {
  test("counts a requested task that never ran and a broken dependency", () => {
    const summary = {
      tasks: [
        { taskId: "//#ruff", execution: { exitCode: 0 } },
        { taskId: "a#build", execution: { exitCode: 1 } },
        { taskId: "a#lint" },
        { taskId: "b#lint", execution: { exitCode: null } },
      ],
    };
    expect(failedTasks(["//#ruff", "a#lint", "b#lint"], summary)).toEqual([
      "a#build",
      "a#lint",
      "b#lint",
    ]);
  });
});

describe("catalog", () => {
  test.each(["1", undefined])(
    "verify runs every submit and train gate without attribution (fail fast %s)",
    async (flag) => {
      const verify = new Set<string>();
      const result = await runVerifySteps(
        { CI_VERIFY_FAIL_FAST: flag },
        () => {
          for (const task of VERIFY_TASKS) verify.add(task);
          return Promise.resolve(0);
        },
        (command) => {
          // Only an exact root script invocation covers a gate outside Turbo.
          if (
            command.length === 4 &&
            command.slice(0, 3).join(" ") === "bun --no-install run" &&
            command[3] !== undefined
          )
            verify.add(command[3]);
          return Promise.resolve(0);
        },
      );
      expect(result).toBe(0);
      expect(ROOT_GATES.has("check-analytics-sites")).toBe(true);
      expect(TRAIN_GATES.has("check-analytics-sites")).toBe(true);
      expect(ROOT_GATES.has("check-patched-deps")).toBe(true);
      expect(TRAIN_GATES.has("check-patched-deps")).toBe(true);
      const gateNames = new Set([...ROOT_GATES.keys(), ...TRAIN_GATES.keys()]);
      expect([...gateNames].filter((task) => !verify.has(task))).toEqual([]);
    },
  );
});
