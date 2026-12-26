import XMLBuilder from "fast-xml-builder";
import { XMLParser } from "fast-xml-parser";
import { SyntaxValidator } from "fast-xml-validator";
import path from "node:path";
import { minimatch } from "minimatch";
import { z } from "zod";
import { vitestSelection } from "./test-manifest-coverage.ts";
import {
  coverageArtifactFilename,
  sanitizeWorkspace,
  type TestManifest,
  type TestStep,
} from "./test-manifest-schema.ts";

type DotnetTestStep = Extract<TestStep, { runner: "dotnet" }>;

type CompleteJUnitReportOptions = {
  runner: TestStep["runner"];
  reportPath: string;
  workspace: string;
  name: string;
  durationSeconds: number;
  exitCode: number;
};

type CompletedJUnitReport = {
  exitCode: number;
  reportingError?: Error;
};

export function applyDefaultEnvironment(
  environment: Record<string, string | undefined>,
  defaults: Readonly<Record<string, string>>,
): void {
  for (const [name, value] of Object.entries(defaults)) {
    if (environment[name] === undefined || environment[name] === "") {
      environment[name] = value;
    }
  }
}

export function reportedWorkspacesForReports(
  manifest: TestManifest,
  reports: readonly string[],
): string[] {
  const packagesByReportDirectory = new Map(
    [...manifest.workspaces, ...manifest.separateTests].map((entry) => [
      sanitizeWorkspace(entry.package),
      entry.package,
    ]),
  );
  const reported = new Set<string>();
  for (const report of reports) {
    const reportDirectory = report.split(/[\\/]/)[0];
    const workspace =
      reportDirectory === undefined
        ? undefined
        : packagesByReportDirectory.get(reportDirectory);
    if (workspace === undefined) {
      throw new Error(
        `JUnit report belongs to an unknown workspace: ${report}`,
      );
    }
    reported.add(workspace);
  }
  return [...reported].sort();
}

export function shouldCollectCoverageForStep(
  workspaceCoverageAlways: boolean | undefined,
  step: TestStep,
  environment: Readonly<Record<string, string | undefined>>,
): boolean {
  return (
    workspaceCoverageAlways === true ||
    (environment["CI_COLLECT_COVERAGE"] === "1" &&
      coverageArtifactFilename(step) !== undefined)
  );
}

export function dotnetCoverageArguments(
  step: DotnetTestStep,
  rawCoverageDirectory: string,
  workingDirectory: string,
): string[] {
  if (step.coverageConfig === undefined) {
    return [];
  }
  return [
    "--coverage",
    "--coverage-output",
    path.join(rawCoverageDirectory, "coverage.cobertura.xml"),
    "--coverage-output-format",
    "cobertura",
    "--coverage-settings",
    path.resolve(workingDirectory, step.coverageConfig),
  ];
}

function stepTargetPaths(step: TestStep): readonly string[] {
  switch (step.runner) {
    case "vitest":
      return step.args ?? [];
    case "go":
    case "cargo":
    case "dotnet":
    case "gradle":
      return step.args;
    case "command":
      return step.command;
  }
}

function pathsOverlap(left: string, right: string): boolean {
  return (
    left === right ||
    left.startsWith(`${right}/`) ||
    right.startsWith(`${left}/`)
  );
}

// Assert that every suite a workspace lists as deliberately excluded from full
// reporting is genuinely not run by any of that workspace's reporting steps. A
// suite added to the steps later can then never silently contradict its
// documented exclusion (or vice versa): the two must stay mutually exclusive.
export function assertExcludedSuitesAreUncovered(manifest: TestManifest): void {
  for (const workspace of manifest.workspaces) {
    if (workspace.excludedSuites === undefined) {
      continue;
    }
    for (const excluded of workspace.excludedSuites) {
      const runByStep = workspace.steps.some((step) => {
        if (step.runner !== "vitest") {
          return stepTargetPaths(step).some(
            (target) =>
              target === excluded.path ||
              target.startsWith(`${excluded.path}/`) ||
              excluded.path.startsWith(`${target}/`),
          );
        }

        const { filters, excludes, directories } = vitestSelection(step);
        const selectedByDirectory =
          directories.length === 0 ||
          directories.some((directory) =>
            pathsOverlap(directory, excluded.path),
          );
        const selectedByFilter =
          filters.length === 0 ||
          filters.some(
            (filter) =>
              pathsOverlap(filter, excluded.path) ||
              filter.includes(excluded.path) ||
              excluded.path.includes(filter),
          );
        const excludedByOption = excludes.some(
          (pattern) =>
            pattern === excluded.path ||
            pattern.startsWith(`${excluded.path}/`) ||
            minimatch(excluded.path, pattern),
        );
        return selectedByDirectory && selectedByFilter && !excludedByOption;
      });
      if (runByStep) {
        throw new Error(
          `${workspace.package} lists ${excluded.path} as an excluded suite but a reporting step already runs it`,
        );
      }
    }
  }
}

const XmlValueSchema = z.json();
const junitParser = new XMLParser({
  ignoreAttributes: false,
  parseTagValue: false,
  trimValues: false,
});

function prefixMatchingNodes(
  child: z.infer<typeof XmlValueSchema>,
  attribute: "name" | "classname",
  prefix: string,
): number {
  const elements = Array.isArray(child) ? child : [child];
  const attributeName = `@_${attribute}`;
  for (const node of elements) {
    if (typeof node !== "object" || node === null || Array.isArray(node)) {
      continue;
    }
    const current = node[attributeName];
    if (typeof current === "string") {
      node[attributeName] = `${prefix}${current}`;
    }
  }
  return elements.length;
}

function prefixElementAttribute(
  value: z.infer<typeof XmlValueSchema>,
  element: "testsuite" | "testcase",
  attribute: "name" | "classname",
  prefix: string,
): number {
  if (Array.isArray(value)) {
    let count = 0;
    for (const child of value) {
      count += prefixElementAttribute(child, element, attribute, prefix);
    }
    return count;
  }
  if (typeof value !== "object" || value === null) {
    return 0;
  }

  let count = 0;
  for (const [key, child] of Object.entries(value)) {
    if (key === element) {
      count += prefixMatchingNodes(child, attribute, prefix);
    }
    count += prefixElementAttribute(child, element, attribute, prefix);
  }
  return count;
}

export function namespaceJUnit(xml: string, workspace: string): string {
  if (xml.trim().length === 0) {
    throw new Error(`${workspace} emitted an empty JUnit report`);
  }
  let parsed: z.infer<typeof XmlValueSchema>;
  try {
    // fast-xml-validator 1.4.1 THROWS a ValidationError on invalid XML instead
    // of returning `{ err }` (its `validate` is now typed `=> true`). The catch
    // below already wraps whatever it throws into the same
    // "malformed JUnit XML" error, so there is no return value left to inspect.
    SyntaxValidator.validate(xml);
    parsed = XmlValueSchema.parse(junitParser.parse(xml));
  } catch (error) {
    throw new Error(`${workspace} emitted malformed JUnit XML`, {
      cause: error,
    });
  }
  const prefix = `${workspace}::`;
  prefixElementAttribute(parsed, "testsuite", "name", prefix);
  const testCases = prefixElementAttribute(
    parsed,
    "testcase",
    "classname",
    prefix,
  );
  if (testCases === 0) {
    throw new Error(`${workspace} emitted a JUnit report with no test cases`);
  }
  return `${new XMLBuilder({ ignoreAttributes: false }).build(parsed)}\n`;
}

/** CI stopped the command (SIGINT or SIGTERM), usually after another failed. */
export function isCancelledExit(exitCode: number): boolean {
  return exitCode === 130 || exitCode === 143;
}

export function syntheticJUnit(
  workspace: string,
  name: string,
  durationSeconds: number,
  exitCode: number,
): string {
  const cancelled = isCancelledExit(exitCode);
  const failures = exitCode === 0 || cancelled ? "0" : "1";
  const skipped = cancelled ? "1" : "0";
  const testcase = {
    "@_classname": `${workspace}::command`,
    "@_name": name,
    "@_time": durationSeconds.toFixed(3),
    ...(cancelled ? { skipped: { "@_message": "cancelled" } } : {}),
    ...(failures === "0"
      ? {}
      : {
          failure: {
            "@_message": `command exited with status ${exitCode.toString()}`,
          },
        }),
  };
  return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLBuilder({
    ignoreAttributes: false,
    format: true,
  }).build({
    testsuites: {
      "@_name": workspace,
      "@_tests": "1",
      "@_failures": failures,
      "@_skipped": skipped,
      testsuite: {
        "@_name": `${workspace}::${name}`,
        "@_tests": "1",
        "@_failures": failures,
        "@_skipped": skipped,
        "@_time": durationSeconds.toFixed(3),
        testcase,
      },
    },
  })}\n`;
}

export function cargoTestJUnit(
  output: { readonly stdout: string; readonly stderr: string },
  name: string,
  durationSeconds: number,
  exitCode: number,
): string {
  const testCases = [output.stdout, output.stderr]
    .join("\n")
    .split("\n")
    .flatMap((line) => {
      const match = /^test (.+) \.\.\. (ok|FAILED|ignored(?:, .*)?)$/.exec(
        line.trim(),
      );
      return match?.[1] === undefined || match[2] === undefined
        ? []
        : [{ name: match[1], status: match[2] }];
    });
  if (exitCode === 0 && testCases.length === 0) {
    throw new Error("cargo test succeeded without reporting any test cases");
  }
  const hasReportedFailure = testCases.some(
    ({ status }) => status === "FAILED",
  );
  const invocationFailure =
    exitCode === 0 || hasReportedFailure
      ? []
      : [
          {
            name: "cargo invocation",
            status: isCancelledExit(exitCode) ? "ignored, cancelled" : "FAILED",
          },
        ];
  const cases = [...testCases, ...invocationFailure];
  const failures = cases.filter(({ status }) => status === "FAILED").length;
  const skipped = cases.filter(({ status }) =>
    status.startsWith("ignored"),
  ).length;
  return `${new XMLBuilder({
    ignoreAttributes: false,
    format: true,
  }).build({
    testsuite: {
      "@_name": name,
      "@_tests": cases.length.toString(),
      "@_failures": failures.toString(),
      "@_skipped": skipped.toString(),
      "@_time": durationSeconds.toFixed(3),
      testcase: cases.map(({ name: testName, status }) => ({
        "@_classname": "cargo",
        "@_name": testName,
        ...(status === "FAILED"
          ? {
              failure: {
                "@_message": `cargo test exited with status ${exitCode.toString()}`,
              },
            }
          : {}),
        ...(status.startsWith("ignored")
          ? {
              skipped: {
                "@_message": status.replace(/^ignored(?:, )?/, ""),
              },
            }
          : {}),
      })),
    },
  })}\n`;
}

export async function removeExistingReport(reportPath: string): Promise<void> {
  const report = Bun.file(reportPath);
  if (await report.exists()) {
    await report.delete();
  }
}

export async function completeJUnitReport({
  reportPath,
  workspace,
  name,
  durationSeconds,
  exitCode,
}: CompleteJUnitReportOptions): Promise<CompletedJUnitReport> {
  try {
    const report = Bun.file(reportPath);
    if (!(await report.exists()) || report.size === 0) {
      await Bun.write(
        reportPath,
        syntheticJUnit(workspace, name, durationSeconds, exitCode),
      );
    } else {
      const xml = await report.text();
      await Bun.write(reportPath, namespaceJUnit(xml, workspace));
    }
    return { exitCode };
  } catch (error) {
    const reportingError =
      error instanceof Error ? error : new Error(String(error));
    return { exitCode, reportingError };
  }
}
