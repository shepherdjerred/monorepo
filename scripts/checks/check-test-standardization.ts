#!/usr/bin/env bun

import path from "node:path";
import { z } from "zod";
import {
  loadTestManifest,
  type TestManifest,
  type TestStep,
} from "../ci/test-manifest-schema.ts";
import { unrunTestFiles } from "../ci/test-manifest-coverage.ts";
import {
  typeTestViolations,
  type TypecheckWorkspace,
} from "./test-standards/type-test-inclusion.ts";

const repositoryRoot = path.resolve(import.meta.dir, "..", "..");
const sourceExtensions = /\.[cm]?[jt]sx?$/u;
const forbiddenTestImport = /bun:test|node:test/u;
const forbiddenDomEnvironment = /@vitest-environment\s+(?:jsdom|happy-dom)\b/u;
const nativeBunTestInvocation = /\[\s*["']bun["']\s*,\s*["']test["']\s*[,\]]/u;
const nativeBunTest = /(?:^|[;&|]\s*)bun(?:\s+--[^\s;&|]+)*\s+test(?:\s|$)/;
const nonVitestRunner = /(?:^|\s)(?:jest|mocha|ava|jasmine)(?:\s|$)/;
const canonicalPlaywright = "bun --no-install --bun playwright test";

type PackageManifest = {
  name?: string | undefined;
  scripts?: Record<string, string> | undefined;
};

type VitestTestStep = Extract<TestStep, { runner: "vitest" }>;

const RootPackageSchema = z.object({ workspaces: z.array(z.string()) });
const PackageManifestSchema = z.object({
  name: z.string().optional(),
  scripts: z.record(z.string(), z.string()).optional(),
});

export function sourceViolation(
  file: string,
  contents: string,
): string | undefined {
  if (forbiddenTestImport.test(contents)) {
    return `${file}: JavaScript and TypeScript tests must import from vitest, not bun:test or node:test`;
  }
  if (forbiddenDomEnvironment.test(contents)) {
    return `${file}: jsdom and happy-dom are retired; use Vitest Browser Mode (*.browser.test.tsx) instead`;
  }
  return nativeBunTestInvocation.test(contents)
    ? `${file}: invoke the workspace's Vitest script instead of spawning bun test`
    : undefined;
}

export function packageScriptViolations(
  file: string,
  manifest: PackageManifest,
): string[] {
  const violations: string[] = [];
  for (const [name, command] of Object.entries(manifest.scripts ?? {})) {
    if (nativeBunTest.test(command)) {
      violations.push(
        `${file}#${name}: use the workspace's Vitest command through bun --no-install --bun`,
      );
    }
    if (nonVitestRunner.test(command)) {
      violations.push(
        `${file}#${name}: Vitest is the only active JavaScript/TypeScript test runner`,
      );
    }
    if (
      command.includes("playwright test") &&
      !command.includes(canonicalPlaywright)
    ) {
      violations.push(
        `${file}#${name}: Playwright must run as ${canonicalPlaywright}`,
      );
    }
  }
  return violations;
}

// File selection cannot see a workspace omitted from every list, especially
// a native package with no JavaScript tests. Check the inventory itself too.
export function workspaceCoverageViolations(
  directories: readonly string[],
  manifest: TestManifest,
): string[] {
  const expected = new Set(directories);
  const classified = new Set<string>();
  const violations: string[] = [];
  for (const { directory } of [
    ...manifest.workspaces,
    ...manifest.testlessWorkspaces,
    ...manifest.separateTests,
  ]) {
    if (!expected.has(directory)) {
      violations.push(
        `scripts/ci-test-manifest.json: ${directory} is absent from package.json workspaces`,
      );
    } else if (classified.has(directory)) {
      violations.push(
        `${directory}: keep exactly one test classification across ci-tests.json and scripts/ci-test-manifest.json`,
      );
    }
    classified.add(directory);
  }
  for (const directory of expected) {
    if (!classified.has(directory)) {
      violations.push(
        `${directory}: add ci-tests.json or document separate tests or no tests in scripts/ci-test-manifest.json`,
      );
    }
  }
  return violations;
}

export function manifestStepViolations(
  packageName: string,
  steps: readonly TestStep[],
): string[] {
  const violations: string[] = [];
  for (const step of steps) {
    if (isInvalidNodeHostedVitestStep(packageName, step)) {
      violations.push(
        `ci-tests.json (${packageName}): Node-hosted Vitest is restricted to Temporal SDK workflow tests with an explicit reason`,
      );
    }
    if (
      step.runner === "command" &&
      (nativeBunTest.test(step.command.join(" ")) ||
        nonVitestRunner.test(step.command.join(" ")))
    ) {
      violations.push(
        `ci-tests.json (${packageName}): JavaScript/TypeScript test steps must use the vitest runner`,
      );
    }
  }
  return violations;
}

function isInvalidNodeHostedVitestStep(
  packageName: string,
  step: TestStep,
): boolean {
  return (
    step.runner === "vitest" &&
    step.runtime === "node" &&
    !isExpectedTemporalWorkflowStep(packageName, step)
  );
}

const WORKFLOW_TEST_PACKAGES = new Set([
  "@shepherdjerred/temporal",
  "@scout-for-lol/temporal",
]);

function isWorkflowTargetPath(arg: string): boolean {
  return (
    (arg === "src/workflows" || arg.startsWith("src/workflows/")) &&
    !arg.split("/").includes("..")
  );
}

function isExpectedTemporalWorkflowStep(
  packageName: string,
  step: VitestTestStep,
): boolean {
  if (!WORKFLOW_TEST_PACKAGES.has(packageName)) return false;
  if (step.runtimeReason === undefined) return false;
  const args = step.args;
  if (args === undefined || args.length === 0) return false;

  let targetCount = 0;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) return false;
    if (arg === "--no-file-parallelism") continue;
    if (arg === "--exclude") {
      const pattern = args[index + 1];
      if (pattern === undefined || !isWorkflowTargetPath(pattern)) return false;
      index += 1;
      continue;
    }
    if (!isWorkflowTargetPath(arg)) return false;
    targetCount += 1;
  }
  return targetCount > 0;
}

function isCheckableSourceFile(
  file: string,
  activeRoots: readonly string[],
): boolean {
  if (!sourceExtensions.test(file)) return false;
  if (
    file === "scripts/checks/check-test-standardization.ts" ||
    file === "scripts/checks/check-test-standardization.test.ts" ||
    file.startsWith("sandbox/")
  ) {
    return false;
  }
  return (
    file.startsWith("scripts/") ||
    file.startsWith("ci/") ||
    activeRoots.some((root) => file.startsWith(`${root}/`))
  );
}

async function collectSourceViolations(
  existingFiles: readonly string[],
  activeRoots: readonly string[],
): Promise<string[]> {
  const violations: string[] = [];
  for (const file of existingFiles) {
    if (!isCheckableSourceFile(file, activeRoots)) continue;
    const violation = sourceViolation(file, await Bun.file(file).text());
    if (violation !== undefined) violations.push(violation);
  }
  return violations;
}

async function main(): Promise<void> {
  const rootManifest = RootPackageSchema.parse(
    await Bun.file(path.join(repositoryRoot, "package.json")).json(),
  );
  const activeRoots = [...new Set(rootManifest.workspaces)];
  const trackedFilesOutput =
    await Bun.$`git ls-files -co --exclude-standard`.text();
  const trackedFiles = trackedFilesOutput.trim().split("\n").filter(Boolean);
  const existingFiles: string[] = [];
  for (const file of trackedFiles) {
    if (await Bun.file(file).exists()) existingFiles.push(file);
  }

  const violations = await collectSourceViolations(existingFiles, activeRoots);

  const typecheckWorkspaces: TypecheckWorkspace[] = [];
  for (const workspace of activeRoots) {
    const file = path.join(workspace, "package.json");
    const manifest = PackageManifestSchema.parse(await Bun.file(file).json());
    violations.push(...packageScriptViolations(file, manifest));
    typecheckWorkspaces.push({
      directory: workspace,
      typecheck: manifest.scripts?.["typecheck"],
    });
  }
  violations.push(
    ...typeTestViolations(repositoryRoot, existingFiles, typecheckWorkspaces),
  );

  const manifest = await loadTestManifest(repositoryRoot);
  violations.push(...workspaceCoverageViolations(activeRoots, manifest));
  for (const workspace of manifest.workspaces) {
    violations.push(
      ...manifestStepViolations(workspace.package, workspace.steps),
    );
  }
  violations.push(
    ...unrunTestFiles(manifest, existingFiles, rootManifest.workspaces),
  );

  if (violations.length > 0) {
    throw new Error(
      `Test standardization violations:\n${violations.join("\n")}`,
    );
  }
  console.log(
    "Vitest and Playwright Bun runtime standards passed; the CI manifest runs every test file; every type test is type-checked.",
  );
}

if (import.meta.main) await main();
