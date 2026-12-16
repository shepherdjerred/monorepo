import { describe, expect, test } from "vitest";
import { buildScaffoldPlan } from "@shepherdjerred/ops-model/service-scaffold/index.ts";
import {
  formatDryRunPlan,
  parseServiceNewArgs,
} from "#handlers/service/index.ts";

describe("toolkit service handler", () => {
  test("parses module, console, web, worker, and rust flags", () => {
    const mod = parseServiceNewArgs([
      "--kind",
      "module",
      "--name",
      "runbooks",
      "--dry-run",
      "--json",
    ]);
    expect(mod.dryRun).toBe(true);
    expect(mod.json).toBe(true);
    expect(mod.input).toEqual({ kind: "module", name: "runbooks" });

    const rustConsole = parseServiceNewArgs([
      "--kind",
      "console",
      "--runtime",
      "rust",
      "--name",
      "blob-ui",
      "--port",
      "7492",
      "--host",
      "blob-ui",
      "--no-flags",
    ]);
    expect(rustConsole.input).toEqual({
      kind: "console",
      runtime: "rust",
      name: "blob-ui",
      port: 7492,
      host: "blob-ui",
      flags: false,
    });
  });

  test("formats human-readable dry-run plan output", () => {
    const plan = buildScaffoldPlan({
      kind: "console",
      name: "audit-viewer",
      port: 7493,
      host: "audit-viewer",
    });
    const rendered = formatDryRunPlan(plan);
    expect(rendered).toContain("Scaffold plan: audit-viewer (console, bun)");
    expect(rendered).toContain("toolkit service activate audit-viewer");
    expect(rendered).toContain("Files to create");
    expect(rendered).toContain("Files to patch");
  });

  test("rejects invalid combinations eagerly", () => {
    expect(() =>
      parseServiceNewArgs([
        "--kind",
        "module",
        "--name",
        "bad",
        "--port",
        "7490",
      ]),
    ).toThrow();
    expect(() =>
      parseServiceNewArgs([
        "--kind",
        "worker",
        "--name",
        "bad",
        "--port",
        "7490",
        "--host",
        "bad",
      ]),
    ).toThrow();
  });
});
