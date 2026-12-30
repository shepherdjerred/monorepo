import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { findComplianceErrors } from "../compliance-check.ts";
import { collectCargoProfileErrors } from "./cargo-profile.ts";

const DIRECTORY = "packages/crate";
const VARIABLES = ["CARGO_PROFILE_DEV_DEBUG", "CARGO_PROFILE_TEST_DEBUG"];
const scripts = {
  build: "cargo build --locked",
  test: "cargo test --locked",
  lint: "cargo clippy --locked",
  typecheck: "cargo check --locked",
};

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "cargo-profile-"));
});

afterEach(async () => {
  await rm(root, { force: true, recursive: true });
});

async function write(file: string, content: unknown): Promise<void> {
  await Bun.write(
    `${root}/${file}`,
    typeof content === "string" ? content : JSON.stringify(content),
  );
}

function passThrough(tasks: Record<string, string[]>): unknown {
  return {
    tasks: Object.fromEntries(
      Object.entries(tasks).map(([task, passThroughEnv]) => [
        task,
        { passThroughEnv },
      ]),
    ),
  };
}

function collect(
  packageScripts: Record<string, string> = scripts,
): Promise<string[]> {
  return collectCargoProfileErrors(
    root,
    new Map([[DIRECTORY, { scripts: packageScripts }]]),
  );
}

describe("collectCargoProfileErrors", () => {
  beforeEach(() => write(`${DIRECTORY}/Cargo.toml`, ""));

  test("accepts tasks that pass every variable, in a turbo.json with comments", async () => {
    const config = JSON.stringify(
      passThrough({
        build: VARIABLES,
        test: VARIABLES,
        lint: VARIABLES,
        typecheck: ["MISE_DATA_DIR", ...VARIABLES],
      }),
    );
    await write(`${DIRECTORY}/turbo.json`, `// a comment\n${config}`);
    expect(await collect()).toEqual([]);
  });

  test("names the task and only the variables it lacks", async () => {
    await write(
      `${DIRECTORY}/turbo.json`,
      passThrough({
        build: ["MISE_DATA_DIR"],
        test: VARIABLES,
        lint: ["CARGO_PROFILE_DEV_DEBUG"],
        typecheck: VARIABLES,
      }),
    );
    expect(await collect()).toEqual([
      `${DIRECTORY}/turbo.json build runs cargo without CARGO_PROFILE_DEV_DEBUG, CARGO_PROFILE_TEST_DEBUG in passThroughEnv`,
      `${DIRECTORY}/turbo.json lint runs cargo without CARGO_PROFILE_TEST_DEBUG in passThroughEnv`,
    ]);
  });

  test("reports every cargo task of a package without a turbo.json", async () => {
    expect(await collect()).toHaveLength(4);
  });

  test.each([
    { runner: "cargo", args: ["--locked"] },
    { runner: "command", name: "db", command: ["mise", "exec", "cargo"] },
  ])("covers test:ci when a $runner step runs cargo", async (step) => {
    await write(`${DIRECTORY}/ci-tests.json`, { steps: [step] });
    const errors = await collect({ "test:ci": "bun run-ci-test.ts" });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("turbo.json test:ci runs cargo");
  });

  test("ignores tasks that do not run cargo", async () => {
    await write(`${DIRECTORY}/ci-tests.json`, {
      steps: [{ runner: "vitest" }],
    });
    expect(
      await collect({ build: "vite build", "test:ci": "bun run-ci-test.ts" }),
    ).toEqual([]);
  });
});

test("ignores a workspace without its own Cargo.toml", async () => {
  expect(await collect()).toEqual([]);
});

test("compliance-check reports the rule for a workspace", async () => {
  await write("package.json", { workspaces: [DIRECTORY] });
  await write("scripts/ci-test-manifest.json", {
    $schema: "./ci-test-manifest.schema.json",
    version: 2,
    testlessWorkspaces: [],
    separateTests: [],
  });
  await write(`${DIRECTORY}/package.json`, { name: "crate", scripts });
  await write(`${DIRECTORY}/README.md`, "# crate\n");
  await write("packages/README.md", "| [crate](crate/) | Crate |\n");
  await write(`${DIRECTORY}/Cargo.toml`, "");
  await write(
    `${DIRECTORY}/turbo.json`,
    passThrough({ test: VARIABLES, lint: VARIABLES, typecheck: VARIABLES }),
  );
  expect(await findComplianceErrors(root)).toEqual([
    `${DIRECTORY}/turbo.json build runs cargo without ${VARIABLES.join(", ")} in passThroughEnv`,
  ]);
});
