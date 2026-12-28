import { describe, expect, test } from "vitest";
import { onlyGateChanges } from "./playwright-gate-inputs.ts";

const oldCommand = "bun scripts/tools/jscpd-check.ts";
const newCommand = "bun scripts/tools/jscpd/index.ts";
const oldScript = { jscpd: oldCommand };
const newScript = { jscpd: newCommand };
const gate = "//#jscpd";
const oldTask = { inputs: ["scripts/tools/jscpd-check.ts"] };
const newTask = { inputs: ["scripts/tools/jscpd/**"] };

function scriptChange(before: unknown, after: unknown): boolean {
  return onlyGateChanges(
    "package.json",
    JSON.stringify({ scripts: before }),
    JSON.stringify({ scripts: after }),
  );
}

function taskChange(before: unknown, after: unknown): boolean {
  return onlyGateChanges(
    "turbo.json",
    JSON.stringify({ tasks: before }),
    JSON.stringify({ tasks: after }),
  );
}

describe("onlyGateChanges", () => {
  test("proves the standalone jscpd move with commented Turbo inputs", () => {
    expect(scriptChange(oldScript, newScript)).toBe(true);
    expect(
      onlyGateChanges(
        "turbo.json",
        JSON.stringify({ tasks: { [gate]: oldTask } }),
        '{\n  // "//#jscpd" reads all sources\n  "tasks": {"//#jscpd":{"inputs":["scripts/tools/jscpd/**"]}}\n}',
      ),
    ).toBe(true);
  });

  test("allows the Windows metrics gate with its specific upstream build", () => {
    expect(
      scriptChange(
        {},
        {
          "dotnet-metrics-ratchet":
            "bun scripts/checks/dotnet-metrics/index.ts",
        },
      ),
    ).toBe(true);
    const task = {
      cache: false,
      dependsOn: ["tasknotes-windows#build"],
      passThroughEnv: ["CI_CHANGED_BASE"],
      inputs: ["scripts/checks/dotnet-metrics/**"],
    };
    expect(taskChange({}, { "//#dotnet-metrics-ratchet": task })).toBe(true);
    expect(
      taskChange(
        {},
        { "//#dotnet-metrics-ratchet": { ...task, dependsOn: ["app#build"] } },
      ),
    ).toBe(false);
  });

  test("requires known commands on both sides and a real registration change", () => {
    expect(scriptChange(oldScript, oldScript)).toBe(false);
    expect(scriptChange(oldScript, {})).toBe(false);
    expect(scriptChange({ jscpd: "bun run build" }, newScript)).toBe(false);
    expect(
      scriptChange(oldScript, { jscpd: newCommand + " && bun run build" }),
    ).toBe(false);
    expect(scriptChange(oldScript, { jscpd: null })).toBe(false);
    expect(taskChange({}, { jscpd: newTask })).toBe(false);
    expect(taskChange({}, { "app#jscpd": newTask })).toBe(false);
  });

  test.each(["postinstall", "build", "test:browser", "unknown"])(
    "keeps full selection for a concurrent %s change",
    (name) => {
      expect(
        scriptChange(oldScript, { ...newScript, [name]: newCommand }),
      ).toBe(false);
      expect(taskChange({}, { [gate]: newTask, ["//#" + name]: newTask })).toBe(
        false,
      );
    },
  );

  test("keeps non-registration changes global", () => {
    for (const field of ["workspaces", "dependencies", "overrides"]) {
      expect(
        onlyGateChanges(
          "package.json",
          JSON.stringify({ scripts: oldScript }),
          JSON.stringify({ scripts: newScript, [field]: {} }),
        ),
      ).toBe(false);
    }
    expect(
      onlyGateChanges(
        "turbo.json",
        '{"tasks":{}}',
        JSON.stringify({ tasks: { [gate]: newTask }, globalEnv: ["NEW_ENV"] }),
      ),
    ).toBe(false);
  });

  test("rejects unknown task options or malformed inputs", () => {
    for (const extra of [
      { inputs: [null] },
      { inputs: [] },
      { inputs: ["  "] },
      { outputs: ["dist/**"] },
      { persistent: true },
    ]) {
      expect(taskChange({}, { [gate]: { ...newTask, ...extra } })).toBe(false);
    }
  });

  test("rejects unchanged consumers even when only the gate changes", () => {
    const build = "bun run jscpd";
    expect(scriptChange({ build, ...oldScript }, { build, ...newScript })).toBe(
      false,
    );
    for (const buildTask of [
      { dependsOn: [gate] },
      { with: ["jscpd"] },
      { dependsOn: ["^jscpd"] },
      { dependsOn: [{ task: gate }] },
    ]) {
      expect(
        taskChange({ build: buildTask }, { build: buildTask, [gate]: newTask }),
      ).toBe(false);
    }
  });

  test("fails closed on invalid, ambiguous, or unsafe documents", () => {
    const after = JSON.stringify({ scripts: newScript });
    for (const before of [
      "{",
      "null",
      '{"scripts":[]}',
      '{"scripts":{"__proto__":"other"}}',
      '{"scripts":{"jscpd":"other","jscpd":"bun scripts/tools/jscpd-check.ts"}}',
      '{"scripts":{"jscpd":"bun scripts/tools/jscpd-check.ts"},"scripts":{}}',
    ]) {
      expect(onlyGateChanges("package.json", before, after)).toBe(false);
    }
    expect(
      onlyGateChanges(
        "turbo.json",
        '{"tasks":{}}',
        '{"tasks":{"//#jscpd":{"inputs":["one"],"inputs":["two"]}}}',
      ),
    ).toBe(false);
  });
});
