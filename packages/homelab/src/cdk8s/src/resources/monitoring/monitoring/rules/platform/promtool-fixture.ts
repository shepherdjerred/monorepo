import { $ } from "bun";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect } from "vitest";
import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";

export async function expectPromtoolFixturePass(
  fixture: Readonly<Record<string, unknown>>,
): Promise<void> {
  const directory = await mkdtemp(path.join(tmpdir(), "temporal-promql-"));
  try {
    const filename = path.join(directory, "cases.json");
    await Bun.write(filename, JSON.stringify(fixture));
    const result = await $`promtool test rules ${filename}`.quiet().nothrow();
    expect(
      result.exitCode,
      `promtool fixture failed:\n${result.stdout.toString()}${result.stderr.toString()}`,
    ).toBe(0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function expectPromtoolCheckAndTestPass(options: {
  readonly prefix: string;
  readonly templatedRules: Readonly<Record<string, unknown>>;
  readonly testRules: Readonly<Record<string, unknown>>;
  readonly tests: readonly Record<string, unknown>[];
  readonly evaluationInterval?: string;
}): Promise<void> {
  const directory = await mkdtemp(path.join(tmpdir(), options.prefix));
  try {
    const templated = path.join(directory, "templated.json");
    const rules = path.join(directory, "rules.json");
    const cases = path.join(directory, "cases.json");
    await Bun.write(templated, JSON.stringify(options.templatedRules));
    const checkResult = await $`promtool check rules ${templated}`
      .quiet()
      .nothrow();
    expect(
      checkResult.exitCode,
      checkResult.stdout.toString() + checkResult.stderr.toString(),
    ).toBe(0);
    await Bun.write(rules, JSON.stringify(options.testRules));
    await Bun.write(
      cases,
      JSON.stringify({
        rule_files: [rules],
        evaluation_interval: options.evaluationInterval ?? "1m",
        tests: options.tests,
      }),
    );
    const testResult = await $`promtool test rules ${cases}`.quiet().nothrow();
    expect(
      testResult.exitCode,
      testResult.stdout.toString() + testResult.stderr.toString(),
    ).toBe(0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** The PromQL text of the named alert, so a test evaluates what ships. */
export function alertExpression(
  rules: readonly {
    readonly alert?: string | undefined;
    readonly expr: { readonly value: unknown };
  }[],
  name: string,
): string {
  const value = rules.find((rule) => rule.alert === name)?.expr.value;
  if (typeof value !== "string") {
    throw new TypeError(`Missing ${name} alert expression`);
  }
  return value;
}

/** The rules ship in order, wired to their expressions, annotated, at warning. */
export function expectWarningRules(
  groups: readonly PrometheusRuleSpecGroups[],
  hold: string,
  expressions: Readonly<Record<string, string>>,
): void {
  const rules = groups.flatMap((group) => group.rules ?? []);
  expect(rules.map((rule) => rule.alert)).toEqual(Object.keys(expressions));
  for (const [name, expression] of Object.entries(expressions)) {
    expect(alertExpression(rules, name)).toBe(expression);
  }
  for (const rule of rules) {
    expect(rule.annotations?.["summary"]).toMatch(/\S/u);
    expect(rule.annotations?.["description"]).toMatch(/\S/u);
    expect(rule.labels).toEqual({ severity: "warning" });
    expect(rule.for).toBe(hold);
  }
}

/** Run `promtool test rules` evaluating one or more expressions at 5m over 1m input series. */
export async function expectPromqlAt5m(
  inputSeries: readonly {
    readonly series: string;
    readonly values: string;
  }[],
  expectations: Readonly<
    Record<
      string,
      readonly { readonly labels: string; readonly value: number }[]
    >
  >,
): Promise<void> {
  await expectPromtoolFixturePass({
    evaluation_interval: "1m",
    tests: [
      {
        interval: "1m",
        input_series: inputSeries,
        promql_expr_test: Object.entries(expectations).map(
          ([expr, samples]) => ({
            expr,
            eval_time: "5m",
            exp_samples: samples,
          }),
        ),
      },
    ],
  });
}

/**
 * A gauge one worker pod publishes at `startHour` and holds until the pod is
 * replaced `lifetimeHours` later, sampled every 5 minutes.
 */
export function podGauge(
  series: string,
  value: number,
  startHour: number,
  lifetimeHours: number,
): { readonly series: string; readonly values: string } {
  const gap = startHour === 0 ? "" : `_x${String(startHour * 12)} `;
  return {
    series,
    values: `${gap}${String(value)}+0x${String(lifetimeHours * 12)} stale`,
  };
}

/** Evaluate one expression at a given hour over series sampled every 5m. */
export async function expectPromqlAtHour(
  expr: string,
  hour: number,
  inputSeries: readonly { readonly series: string; readonly values: string }[],
  samples: readonly { readonly labels: string; readonly value: number }[],
): Promise<void> {
  await expectPromtoolFixturePass({
    evaluation_interval: "5m",
    tests: [
      {
        interval: "5m",
        input_series: inputSeries,
        promql_expr_test: [
          { expr, eval_time: `${String(hour)}h`, exp_samples: samples },
        ],
      },
    ],
  });
}
