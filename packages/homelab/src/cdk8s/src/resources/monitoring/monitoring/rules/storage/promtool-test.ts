import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect } from "vitest";
import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";

/** Runs `promtool test rules` on a written unit-test file and asserts it passed. */
export async function expectPromtoolRulesPass(testFile: string): Promise<void> {
  const child = Bun.spawn(["promtool", "test", "rules", testFile], {
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expect(exitCode, stdout + stderr).toBe(0);
}

/**
 * Runs promtool unit `tests` (each at a 1m interval) against rule `groups`.
 * Annotations are dropped: labels and timing are under test, the prose is
 * not. Groups left with no rules are omitted. Rules are evaluated every
 * `evaluationInterval`; a test spanning days should widen it to the rule's own
 * resolution, since evaluating every minute of a week takes several seconds.
 */
export async function expectPromtoolRuleTestsPass(
  groups: readonly PrometheusRuleSpecGroups[],
  tests: readonly Record<string, unknown>[],
  evaluationInterval = "1m",
): Promise<void> {
  const directory = await mkdtemp(path.join(tmpdir(), "promtool-rules-"));
  try {
    const rules = groups
      .map((group) => ({
        ...group,
        rules: (group.rules ?? []).map(({ annotations: _prose, ...rule }) => ({
          ...rule,
          expr: rule.expr.value,
        })),
      }))
      .filter((group) => group.rules.length > 0);
    await Bun.write(
      path.join(directory, "rules.json"),
      JSON.stringify({ groups: rules }),
    );
    const testFile = path.join(directory, "tests.json");
    await Bun.write(
      testFile,
      JSON.stringify({
        rule_files: ["rules.json"],
        evaluation_interval: evaluationInterval,
        tests: tests.map((entry) => ({ interval: "1m", ...entry })),
      }),
    );
    await expectPromtoolRulesPass(testFile);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
