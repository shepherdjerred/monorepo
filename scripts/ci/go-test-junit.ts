#!/usr/bin/env bun
/**
 * Run `go test -json` and emit per-testcase JUnit XML to `CI_JUNIT_REPORT_PATH`
 * (when set) while streaming human-readable test output to stdout.
 */
import path from "node:path";
import { mkdir } from "node:fs/promises";
import XMLBuilder from "fast-xml-builder";
import { z } from "zod";

const GoTestEventSchema = z.object({
  Action: z.string(),
  Package: z.string().optional(),
  Test: z.string().optional(),
  Elapsed: z.number().optional(),
  Output: z.string().optional(),
});
type GoTestEvent = z.infer<typeof GoTestEventSchema>;

type CaseAcc = {
  readonly pkg: string;
  readonly name: string;
  status: "passed" | "failed" | "skipped";
  elapsed: number;
  output: string[];
};

export function injectJsonFlag(args: readonly string[]): string[] {
  if (args.includes("-json")) return [...args];
  const testIndex = args.indexOf("test");
  if (testIndex === -1) return [...args];
  return [
    ...args.slice(0, testIndex + 1),
    "-json",
    ...args.slice(testIndex + 1),
  ];
}

function parseEventLine(line: string): GoTestEvent | undefined {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return undefined;
  try {
    const parsed = GoTestEventSchema.safeParse(JSON.parse(trimmed));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function applyEvent(
  cases: Map<string, CaseAcc>,
  order: string[],
  ev: GoTestEvent,
): void {
  if (ev.Package === undefined || ev.Test === undefined) return;
  const key = `${ev.Package}\0${ev.Test}`;
  let entry = cases.get(key);
  if (entry === undefined) {
    entry = {
      pkg: ev.Package,
      name: ev.Test,
      status: "passed",
      elapsed: 0,
      output: [],
    };
    cases.set(key, entry);
    order.push(key);
  }
  if (ev.Output !== undefined) entry.output.push(ev.Output);
  if (ev.Elapsed !== undefined) entry.elapsed = ev.Elapsed;
  switch (ev.Action) {
    case "fail":
      entry.status = "failed";
      break;
    case "skip":
      entry.status = "skipped";
      break;
    case "pass":
      entry.status = "passed";
      break;
    default:
      break;
  }
}

function groupByPackage(
  cases: ReadonlyMap<string, CaseAcc>,
  order: readonly string[],
  fallbackSuiteName: string,
  exitCode: number,
): Map<string, CaseAcc[]> {
  const byPkg = new Map<string, CaseAcc[]>();
  for (const key of order) {
    const item = cases.get(key);
    if (item === undefined) continue;
    const list = byPkg.get(item.pkg);
    if (list === undefined) byPkg.set(item.pkg, [item]);
    else list.push(item);
  }
  if (byPkg.size === 0) {
    byPkg.set(fallbackSuiteName, [
      {
        pkg: fallbackSuiteName,
        name: "go-test",
        status: exitCode === 0 ? "passed" : "failed",
        elapsed: 0,
        output:
          exitCode === 0
            ? []
            : [`go test exited with status ${String(exitCode)}`],
      },
    ]);
  }
  return byPkg;
}

export function goTestJsonToJUnit(
  jsonl: string,
  fallbackSuiteName: string,
  exitCode: number,
): string {
  const cases = new Map<string, CaseAcc>();
  const order: string[] = [];
  for (const line of jsonl.split("\n")) {
    const ev = parseEventLine(line);
    if (ev !== undefined) applyEvent(cases, order, ev);
  }

  const byPkg = groupByPackage(cases, order, fallbackSuiteName, exitCode);
  const suites = [...byPkg.entries()].map(([pkg, pkgCases]) => {
    const failures = pkgCases.filter((item) => item.status === "failed").length;
    const skipped = pkgCases.filter((item) => item.status === "skipped").length;
    const totalTime = pkgCases.reduce((sum, item) => sum + item.elapsed, 0);
    return {
      "@_name": pkg,
      "@_tests": pkgCases.length.toString(),
      "@_failures": failures.toString(),
      "@_skipped": skipped.toString(),
      "@_time": totalTime.toFixed(3),
      testcase: pkgCases.map((item) => ({
        "@_classname": item.pkg,
        "@_name": item.name,
        "@_time": item.elapsed.toFixed(3),
        ...(item.status === "failed"
          ? {
              failure: {
                "@_message":
                  item.output.join("").trim().slice(0, 500) ||
                  `go test failed (${item.name})`,
              },
            }
          : {}),
        ...(item.status === "skipped" ? { skipped: {} } : {}),
      })),
    };
  });

  return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLBuilder({
    ignoreAttributes: false,
    format: true,
  }).build({ testsuites: { testsuite: suites } })}\n`;
}

async function main(args: readonly string[]): Promise<number> {
  const goArgs = injectJsonFlag(args);
  const child = Bun.spawn(["go", ...goArgs], {
    stdin: "inherit",
    stdout: "pipe",
    stderr: "inherit",
    env: Bun.env,
    windowsHide: true,
  });
  const stdout = await new Response(child.stdout).text();
  const exitCode = await child.exited;

  for (const line of stdout.split("\n")) {
    const ev = parseEventLine(line);
    if (ev !== undefined) {
      if (ev.Output !== undefined) process.stdout.write(ev.Output);
    } else if (line.trim().length > 0) {
      process.stdout.write(`${line}\n`);
    }
  }

  const reportPath = Bun.env["CI_JUNIT_REPORT_PATH"]?.trim();
  if (reportPath !== undefined && reportPath.length > 0) {
    await mkdir(path.dirname(reportPath), { recursive: true });
    await Bun.write(reportPath, goTestJsonToJUnit(stdout, "go-test", exitCode));
  }
  return exitCode;
}

if (import.meta.main) {
  process.exitCode = await main(Bun.argv.slice(2));
}
