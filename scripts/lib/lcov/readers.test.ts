import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { measureReports } from "./measure.ts";
import {
  addCoberturaReport,
  addGoProfile,
  type MergedCoverage,
  summarizeCoverage,
} from "./merge.ts";

const MODULE = "example.com/repo/provider";
const GO_MOD = `module ${MODULE}\n\ngo 1.26\n`;
const PROFILE = [
  "mode: set",
  `${MODULE}/internal/client.go:4.2,6.19 3 1`,
  `${MODULE}/internal/client.go:7.3,8.1 1 0`,
].join("\n");

const line = (index: number, hits: number) =>
  `<line number="${String(index + 1)}" hits="${String(hits)}" branch="False" />`;

/** A class with one method per `[name, hits]`, each on its own line. */
function cobertura(file: string, methods: readonly [string, number][]): string {
  return `\u{FEFF}<?xml version="1.0" encoding="utf-8" standalone="yes"?>
<coverage><packages><package name="App"><classes>
<class name="App.Route" filename="${file}">
<methods>${methods
    .map(
      ([name, hits], index) =>
        `<method name="${name}" signature="()"><lines>${line(index, hits)}</lines></method>`,
    )
    .join("")}</methods>
<lines>${methods.map(([, hits], index) => line(index, hits)).join("")}</lines>
</class></classes></package><package name="Empty"><classes /></package></packages></coverage>`;
}

describe("Go profiles", () => {
  test("count statements and merge with a second run of the same block", () => {
    const merged: MergedCoverage = new Map();
    addGoProfile(merged, PROFILE, GO_MOD);
    expect([...merged.keys()]).toEqual(["internal/client.go"]);
    expect(summarizeCoverage(merged).lines).toEqual({ covered: 3, total: 4 });
    addGoProfile(
      merged,
      `mode: set\n${MODULE}/internal/client.go:7.3,8.1 1 1`,
      GO_MOD,
    );
    expect(summarizeCoverage(merged).lines).toEqual({ covered: 4, total: 4 });
  });

  test("reject a malformed record, another module and a go.mod without one", () => {
    expect(() => {
      addGoProfile(new Map(), "garbage", GO_MOD);
    }).toThrow("Malformed coverage record: garbage");
    expect(() => {
      addGoProfile(new Map(), PROFILE, "module example.com/other");
    }).toThrow("is outside the Go module example.com/other");
    expect(() => {
      addGoProfile(new Map(), PROFILE, "go 1.26\n");
    }).toThrow("declares no module");
  });
});

describe("Cobertura reports", () => {
  test("merge the lines and methods of two test projects", () => {
    const merged: MergedCoverage = new Map();
    const file = "/repo/app/src/Route.cs";
    addCoberturaReport(
      merged,
      cobertura(file, [
        ["Parse", 2],
        ["Format", 0],
        ["Reset", 0],
      ]),
      "/repo/app",
    );
    expect([...merged.keys()]).toEqual(["src/Route.cs"]);
    expect(summarizeCoverage(merged)).toEqual({
      lines: { covered: 1, total: 3 },
      functions: { covered: 1, total: 3 },
    });
    addCoberturaReport(merged, cobertura(file, [["Format", 1]]), "/repo/app");
    // The second report's line 1 is Format's; Parse keeps its own hits.
    expect(summarizeCoverage(merged).functions).toEqual({
      covered: 2,
      total: 3,
    });
  });

  test("reject a file that is not a Cobertura report", () => {
    expect(() => {
      addCoberturaReport(new Map(), "<html></html>", "/repo/app");
    }).toThrow();
  });
});

describe("measuring a workspace", () => {
  let root = "";
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "coverage-measure-"));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("a Go workspace has no functions figure", async () => {
    await Bun.write(path.join(root, "go.mod"), GO_MOD);
    const report = path.join(root, "reports/coverage.out");
    await Bun.write(report, PROFILE);
    expect(
      await measureReports({
        workspaceRoot: root,
        nestedWorkspaces: [],
        reports: [{ path: report, functions: false }],
      }),
    ).toEqual({
      status: "measured",
      measured: { lines: 75, functions: undefined },
    });
  });

  test("Cobertura and LCOV reports of one workspace add up", async () => {
    const xml = path.join(root, "reports/unit/coverage.cobertura.xml");
    const lcov = path.join(root, "reports/scripts/lcov.info");
    await Bun.write(
      xml,
      cobertura(path.join(root, "src/Route.cs"), [
        ["Parse", 1],
        ["Format", 0],
      ]),
    );
    await Bun.write(lcov, "SF:scripts/run.ts\nDA:1,1\nDA:2,1\nend_of_record\n");
    const options = {
      workspaceRoot: root,
      nestedWorkspaces: [],
      reports: [xml, lcov].map((report) => ({ path: report, functions: true })),
    };
    expect(await measureReports(options)).toEqual({
      status: "measured",
      measured: { lines: 75, functions: 50 },
    });
    await Bun.write(lcov, "");
    expect(await measureReports(options)).toEqual({
      status: "empty",
      reports: [lcov],
    });
  });

  test("a report no reader knows is an error", async () => {
    const report = path.join(root, "jacoco.xml");
    await Bun.write(report, "<report />");
    await expect(
      measureReports({
        workspaceRoot: root,
        nestedWorkspaces: [],
        reports: [{ path: report, functions: true }],
      }),
    ).rejects.toThrow("No reader for coverage report");
  });
});
