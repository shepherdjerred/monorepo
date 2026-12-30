import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ARCHITECTURE_ALLOWLIST_FILE,
  type BaseAllowlistReader,
  collectArchitectureOptInErrors,
  parseArchitectureAllowlist,
  readAllowlistAtChangeBase,
  runsCheckArchitecture,
} from "./architecture-opt-in.ts";
import { findComplianceErrors } from "../compliance-check.ts";

type Package = {
  scripts?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

const optedIn: Package = {
  scripts: { lint: "oxlint-run . && check-architecture" },
  devDependencies: { "@shepherdjerred/architecture": "workspace:*" },
};
const notOptedIn: Package = { scripts: { lint: "oxlint-run ." } };
const config = `import { defineArchitecture } from "@shepherdjerred/architecture";\nexport default defineArchitecture({});\n`;
const REASON = "Fails today: 2 no-circular violation(s) to break first.";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "architecture-opt-in-"));
});

afterEach(async () => {
  await rm(root, { force: true, recursive: true });
});

async function workspace(
  directory: string,
  opts: { typescript?: boolean; config?: boolean } = {},
): Promise<void> {
  await mkdir(`${root}/${directory}`, { recursive: true });
  if (opts.typescript !== false) {
    await Bun.write(`${root}/${directory}/tsconfig.json`, "{}");
  }
  if (opts.config === true) {
    await Bun.write(`${root}/${directory}/architecture.config.ts`, config);
  }
}

async function allowlist(names: string[], reason = REASON): Promise<void> {
  await Bun.write(
    `${root}/${ARCHITECTURE_ALLOWLIST_FILE}`,
    JSON.stringify({
      version: 1,
      measured: "2026-12-18",
      workspaces: names.map((name) => ({ workspace: name, reason })),
    }),
  );
}

const baseOf =
  (names: readonly string[] | undefined): BaseAllowlistReader =>
  () =>
    Promise.resolve(names);

async function errors(
  packages: Record<string, Package>,
  base: readonly string[] | "absent" = [],
): Promise<string[]> {
  return await collectArchitectureOptInErrors(
    root,
    new Map(Object.entries(packages)),
    baseOf(base === "absent" ? undefined : base),
  );
}

const unsortedMessage = (name: string): string =>
  `architecture allowlist is not sorted and unique at ${name}: keep ${ARCHITECTURE_ALLOWLIST_FILE} in code-unit order with one entry per workspace`;

async function commit(message: string): Promise<void> {
  await Bun.$`git add . && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m ${message}`
    .cwd(root)
    .quiet();
}

describe("runsCheckArchitecture", () => {
  const scripts = {
    "check:architecture": "check-architecture",
    loop: "bun run loop",
    indirect: "bun check:architecture",
  };

  test.each([
    ["oxlint-run . && check-architecture", true],
    ["FORCE_COLOR=1 check-architecture", true],
    ["oxlint-run . && bun run check:architecture", true],
    ["bun indirect", true],
    ["oxlint-run . || check-architecture --help; true", true],
    ["echo check-architecture", false],
    ["bun run loop", false],
    ["bun run missing", false],
    ["bun", false],
    ["oxlint-run .", false],
  ])("%s runs it: %s", (command, expected) => {
    expect(runsCheckArchitecture(command, scripts)).toBe(expected);
  });
});

describe("collectArchitectureOptInErrors", () => {
  test("passes an opted-in workspace and ignores non-TypeScript ones", async () => {
    await workspace("packages/good", { config: true });
    await workspace("packages/rust", { typescript: false });
    expect(
      await errors({ "packages/good": optedIn, "packages/rust": notOptedIn }),
    ).toEqual([]);
  });

  test("fails a TypeScript workspace that is neither opted in nor listed", async () => {
    await workspace("packages/new");
    expect(await errors({ "packages/new": notOptedIn })).toEqual([
      'packages/new is a TypeScript workspace that does not run check-architecture: add an architecture.config.ts that calls defineArchitecture, a "@shepherdjerred/architecture": "workspace:*" devDependency, a lint script that runs check-architecture (packages/architecture/README.md)',
    ]);
  });

  test("fails a workspace that drops the check from lint", async () => {
    await workspace("packages/dropped", { config: true });
    expect(
      await errors({
        "packages/dropped": { ...optedIn, scripts: { lint: "oxlint-run ." } },
      }),
    ).toEqual([
      "packages/dropped is a TypeScript workspace that does not run check-architecture: add a lint script that runs check-architecture (packages/architecture/README.md)",
    ]);
  });

  test("fails a config that does not call defineArchitecture", async () => {
    await workspace("packages/empty");
    await Bun.write(`${root}/packages/empty/architecture.config.ts`, "");
    expect(await errors({ "packages/empty": optedIn })).toEqual([
      "packages/empty is a TypeScript workspace that does not run check-architecture: add an architecture.config.ts that calls defineArchitecture (packages/architecture/README.md)",
    ]);
  });

  test("accepts the check in a lint:* part of a Turbo transit lint", async () => {
    await workspace("packages/split", { config: true });
    const tasks = { lint: { dependsOn: ["lint:ts", "lint:architecture"] } };
    await Bun.write(
      `${root}/packages/split/turbo.json`,
      JSON.stringify({ extends: ["//"], tasks }),
    );
    const scripts = {
      "lint:ts": "oxlint-run .",
      "lint:architecture": "check-architecture",
    };
    expect(await errors({ "packages/split": { ...optedIn, scripts } })).toEqual(
      [],
    );
  });

  test("fails a workspace with no lint and no turbo.json", async () => {
    await workspace("packages/bare", { config: true });
    expect(
      await errors({ "packages/bare": { ...optedIn, scripts: {} } }),
    ).toEqual([
      "packages/bare is a TypeScript workspace that does not run check-architecture: add a lint script that runs check-architecture (packages/architecture/README.md)",
    ]);
  });

  test("lets a listed workspace stay out until it opts in", async () => {
    await workspace("packages/legacy");
    await allowlist(["packages/legacy"]);
    expect(
      await errors({ "packages/legacy": notOptedIn }, ["packages/legacy"]),
    ).toEqual([]);
  });

  test("fails a stale entry for a workspace that now runs the check", async () => {
    await workspace("packages/legacy", { config: true });
    await allowlist(["packages/legacy"]);
    expect(
      await errors({ "packages/legacy": optedIn }, ["packages/legacy"]),
    ).toEqual([
      `stale architecture allowlist entry packages/legacy: it runs check-architecture; remove it from ${ARCHITECTURE_ALLOWLIST_FILE}`,
    ]);
  });

  test("fails an entry for a removed or non-TypeScript workspace", async () => {
    await workspace("packages/rust", { typescript: false });
    await allowlist(["packages/gone", "packages/rust"]);
    expect(
      await errors({ "packages/rust": notOptedIn }, [
        "packages/gone",
        "packages/rust",
      ]),
    ).toEqual([
      `stale architecture allowlist entry packages/gone: it is not a TypeScript workspace; remove it from ${ARCHITECTURE_ALLOWLIST_FILE}`,
      `stale architecture allowlist entry packages/rust: it is not a TypeScript workspace; remove it from ${ARCHITECTURE_ALLOWLIST_FILE}`,
    ]);
  });

  test("fails an entry the change base did not have", async () => {
    await workspace("packages/legacy");
    await workspace("packages/new");
    await allowlist(["packages/legacy", "packages/new"]);
    const packages = {
      "packages/legacy": notOptedIn,
      "packages/new": notOptedIn,
    };
    expect(await errors(packages, ["packages/legacy"])).toEqual([
      "architecture allowlist entry packages/new is new since the change base: the allowlist only shrinks, so opt the workspace in instead",
    ]);
    // The change that introduces the allowlist has no base copy to compare.
    expect(await errors(packages, "absent")).toEqual([]);
  });

  test("fails an unsorted or duplicated allowlist", async () => {
    await workspace("packages/a");
    await workspace("packages/b");
    await allowlist(["packages/b", "packages/a", "packages/a"]);
    const packages = { "packages/a": notOptedIn, "packages/b": notOptedIn };
    expect(await errors(packages, ["packages/a", "packages/b"])).toEqual([
      unsortedMessage("packages/a"),
      unsortedMessage("packages/a"),
    ]);
  });

  test("rejects an entry without a real reason", async () => {
    await workspace("packages/legacy");
    await allowlist(["packages/legacy"], "todo");
    await expect(errors({ "packages/legacy": notOptedIn })).rejects.toThrow(
      /too_small|at least 20/,
    );
  });
});

describe("the committed allowlist", () => {
  test("parses, and every entry gives a reason", async () => {
    const repoRoot = path.join(import.meta.dir, "..", "..", "..");
    const parsed = parseArchitectureAllowlist(
      await Bun.file(`${repoRoot}/${ARCHITECTURE_ALLOWLIST_FILE}`).text(),
    );
    expect(parsed.workspaces.length).toBeGreaterThan(0);
  });
});

describe("findComplianceErrors", () => {
  test("reports a TypeScript workspace that does not run check-architecture", async () => {
    await mkdir(`${root}/scripts`, { recursive: true });
    await Bun.write(
      `${root}/package.json`,
      JSON.stringify({ workspaces: ["packages/new", "scripts"] }),
    );
    await Bun.write(`${root}/scripts/package.json`, "{}");
    await Bun.write(`${root}/scripts/README.md`, "# scripts\n");
    await Bun.write(
      `${root}/scripts/ci-test-manifest.json`,
      JSON.stringify({
        $schema: "./ci-test-manifest.schema.json",
        version: 2,
        testlessWorkspaces: [],
        separateTests: [],
      }),
    );
    await mkdir(`${root}/packages/new`, { recursive: true });
    await Bun.write(`${root}/packages/README.md`, "| [new](new/) | New |\n");
    await Bun.write(`${root}/packages/new/README.md`, "# new\n");
    await Bun.write(
      `${root}/packages/new/tsconfig.json`,
      JSON.stringify({ extends: "../../tsconfig.base.json" }),
    );
    await Bun.write(
      `${root}/packages/new/package.json`,
      JSON.stringify({
        type: "module",
        scripts: {
          build: "bun build.ts",
          test: "bun test",
          lint: "oxlint-run --max-warnings=0 .",
          typecheck: "astro check",
        },
      }),
    );
    expect(await findComplianceErrors(root)).toEqual([
      'packages/new is a TypeScript workspace that does not run check-architecture: add an architecture.config.ts that calls defineArchitecture, a "@shepherdjerred/architecture": "workspace:*" devDependency, a lint script that runs check-architecture (packages/architecture/README.md)',
    ]);
  });
});

// Real git repositories: slow on a loaded host, so the suite allows 60 s.
describe("readAllowlistAtChangeBase", { timeout: 60_000 }, () => {
  const previousBase = Bun.env["CI_CHANGED_BASE"];

  afterEach(() => {
    if (previousBase === undefined) delete Bun.env["CI_CHANGED_BASE"];
    else Bun.env["CI_CHANGED_BASE"] = previousBase;
  });

  test("reads the base copy, or undefined before the allowlist existed", async () => {
    await Bun.$`git init -q -b main`.cwd(root).quiet();
    await commit("empty");
    Bun.env["CI_CHANGED_BASE"] = "HEAD";
    expect(await readAllowlistAtChangeBase(root)).toBeUndefined();

    await allowlist(["packages/legacy"]);
    await commit("allowlist");
    expect(await readAllowlistAtChangeBase(root)).toEqual(["packages/legacy"]);
  });

  test("throws when the base cannot be resolved", async () => {
    await Bun.$`git init -q -b main`.cwd(root).quiet();
    await commit("empty");
    Bun.env["CI_CHANGED_BASE"] = "no-such-ref";
    await expect(readAllowlistAtChangeBase(root)).rejects.toThrow(
      /cannot resolve the change base/,
    );
  });
});
