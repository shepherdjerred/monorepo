/**
 * Collectors for the YAML-configured linters: hadolint, kube-linter,
 * golangci-lint, SwiftLint (with its baseline file) and PHPStan.
 */

import { parse } from "yaml";
import {
  field,
  fields,
  list,
  plain,
  shortHash,
  strings,
  type Collector,
} from "./tool-collector.ts";

/** hadolint: ignored rules, rules lowered by `override`, a raised threshold. */
export const hadolint: Collector = {
  family: "hadolint",
  pathspecs: ["*.hadolint.y*ml"],
  file: /(?:^|\/)\.hadolint\.ya?ml$/u,
  entries: (_path, text) => {
    const config: unknown = parse(text);
    const override = field(config, "override");
    const threshold = field(config, "failure-threshold");
    return plain([
      ...strings(field(config, "ignored")).map((rule) => `ignored ${rule}`),
      ...["warning", "info", "style"].flatMap((level) =>
        strings(field(override, level)).map(
          (rule) => `override ${level} ${rule}`,
        ),
      ),
      ...(typeof threshold === "string" && threshold !== "style"
        ? [`failure-threshold ${threshold}`]
        : []),
    ]);
  },
};

/** kube-linter: excluded checks, ignored paths, and a default-only set. */
export const kubeLinter: Collector = {
  family: "kube-linter",
  pathspecs: ["*.kube-linter.y*ml"],
  file: /(?:^|\/)\.kube-linter\.ya?ml$/u,
  entries: (_path, text) => {
    const checks = field(parse(text), "checks");
    return plain([
      ...strings(field(checks, "exclude")).map((check) => `exclude ${check}`),
      ...strings(field(checks, "ignorePaths")).map((p) => `ignore-path ${p}`),
      ...(field(checks, "addAllBuiltIn") === true
        ? []
        : ["builtin-checks default-only"]),
      ...(field(checks, "doNotAutoAddDefaults") === true
        ? ["doNotAutoAddDefaults"]
        : []),
    ]);
  },
};

function exclusionRule(rule: unknown): string[] {
  const matchers = ["path", "path-except", "text", "source"]
    .map((key) => [key, field(rule, key)] as const)
    .filter(([, value]) => typeof value === "string")
    .map(([key, value]) => `${key}=${String(value)}`)
    .join(" ");
  const linters = strings(field(rule, "linters"));
  return (linters.length === 0 ? ["*"] : linters).map(
    (linter) => `exclusion ${linter} ${matchers}`,
  );
}

const LINTER_SETTING_EXCLUDES = ["excludes", "exclude", "disable"];

/** golangci-lint v2: disabled linters, exclusions, per-linter excludes. */
export const golangci: Collector = {
  family: "golangci-lint",
  pathspecs: ["*.golangci.y*ml"],
  file: /(?:^|\/)\.golangci\.ya?ml$/u,
  entries: (_path, text) => {
    const config: unknown = parse(text);
    const linters = field(config, "linters");
    const exclusions = field(linters, "exclusions");
    const formatters = field(config, "formatters");
    return plain([
      ...strings(field(linters, "disable")).map((name) => `disable ${name}`),
      ...strings(field(exclusions, "presets")).map(
        (preset) => `exclusion-preset ${preset}`,
      ),
      ...strings(field(exclusions, "paths")).map((p) => `exclusion-path ${p}`),
      ...list(field(exclusions, "rules")).flatMap((rule) =>
        exclusionRule(rule),
      ),
      ...fields(field(linters, "settings")).flatMap(([linter, settings]) =>
        LINTER_SETTING_EXCLUDES.flatMap((key) =>
          strings(field(settings, key)).map(
            (value) => `setting ${linter}.${key} ${value}`,
          ),
        ),
      ),
      ...strings(field(field(formatters, "exclusions"), "paths")).map(
        (p) => `formatter-exclusion-path ${p}`,
      ),
    ]);
  },
};

/** SwiftLint: disabled rules, excluded paths, `only_rules`, a baseline. */
export const swiftlint: Collector = {
  family: "swiftlint",
  pathspecs: ["*.swiftlint*.yml"],
  file: /(?:^|\/)\.swiftlint[^/]*\.ya?ml$/u,
  entries: (_path, text) => {
    const config: unknown = parse(text);
    const baseline = field(config, "baseline");
    return plain([
      ...strings(field(config, "disabled_rules")).map(
        (rule) => `disabled ${rule}`,
      ),
      ...strings(field(config, "excluded")).map((p) => `excluded ${p}`),
      ...(field(config, "only_rules") === undefined ? [] : ["only_rules"]),
      ...(typeof baseline === "string" ? [`baseline ${baseline}`] : []),
    ]);
  },
};

/** A SwiftLint baseline: one entry per (rule, file), with its count. */
export const swiftlintBaseline: Collector = {
  family: "swiftlint",
  pathspecs: ["*.swiftlint*.json"],
  file: /(?:^|\/)\.swiftlint[^/]*baseline[^/]*\.json$/u,
  entries: (_path, text) => {
    const counts = new Map<string, number>();
    for (const item of list(JSON.parse(text))) {
      const violation = field(item, "violation");
      const rule = field(violation, "ruleIdentifier");
      const file = field(field(violation, "location"), "file");
      if (typeof rule !== "string" || typeof file !== "string") {
        throw new TypeError(
          `SwiftLint baseline entry without a rule or file: ${JSON.stringify(item)}`,
        );
      }
      const key = `violation ${rule} @ ${file}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return plain([...counts].map(([key, count]) => `${key} x${String(count)}`));
  },
};

/** Every parameter set to `false`, by its dotted name. */
function switchedOff(value: unknown, prefix = ""): string[] {
  return fields(value).flatMap(([key, nested]) =>
    nested === false
      ? [`off ${prefix}${key}`]
      : switchedOff(nested, `${prefix}${key}.`),
  );
}

/** The keys by which a `disallowed*` rule names what it bans. */
const DISALLOWED_TARGETS = new Set([
  "attribute",
  "class",
  "constant",
  "controlStructure",
  "enum",
  "function",
  "keyword",
  "method",
  "namespace",
  "property",
  "structure",
  "superglobal",
]);

/**
 * Every exception a rule of `spaze/phpstan-disallowed-calls` accepts, such as
 * `allowIn`, one entry for each value.
 */
function disallowedExceptions(parameters: unknown): string[] {
  return fields(parameters)
    .filter(([name]) => name.startsWith("disallowed"))
    .flatMap(([name, rules]) =>
      list(rules).flatMap((rule) => {
        const target = fields(rule)
          .filter(([key]) => DISALLOWED_TARGETS.has(key))
          .flatMap(([, value]) => strings(value))
          .join(",");
        return fields(rule)
          .filter(([key]) => key.startsWith("allow"))
          .flatMap(([key, value]) =>
            list(value).map(
              (item) =>
                `${name} ${target} ${key} ${typeof item === "string" ? item : JSON.stringify(item)}`,
            ),
          );
      }),
    );
}

/**
 * PHPStan: ignored errors, excluded paths, checks switched off, exceptions to
 * a disallowed call and a level below the strictest. A NEON file must stay readable as YAML; the baseline
 * PHPStan writes is not, and the quality ratchet counts it instead.
 */
export const phpstan: Collector = {
  family: "phpstan",
  pathspecs: ["*.neon", "*.neon.dist"],
  file: /(?<!(?:^|\/)phpstan-baseline)\.neon(?:\.dist)?$/u,
  entries: (_path, text) => {
    const parameters = field(parse(text), "parameters");
    const level = field(parameters, "level");
    return plain([
      ...list(field(parameters, "ignoreErrors")).map((rule) =>
        typeof rule === "string"
          ? `ignore ${rule}`
          : `ignore ${shortHash(JSON.stringify(rule))}`,
      ),
      ...fields(field(parameters, "excludePaths")).flatMap(([key, paths]) =>
        strings(paths).map((path) => `exclude ${key} ${path}`),
      ),
      ...(Array.isArray(field(parameters, "excludePaths"))
        ? strings(field(parameters, "excludePaths")).map(
            (path) => `exclude ${path}`,
          )
        : []),
      ...switchedOff(parameters),
      ...disallowedExceptions(parameters),
      ...(level === 10 ? [] : [`level ${JSON.stringify(level ?? null)}`]),
    ]);
  },
};
