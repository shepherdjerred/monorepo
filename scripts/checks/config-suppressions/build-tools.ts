/**
 * Collectors for build-file linter settings: .NET (`.editorconfig` analyzer
 * severities, MSBuild properties), PMD rulesets, Cargo lint tables, and the
 * Python tools (ruff, pyright) in their own files or `pyproject.toml`.
 */

import { XMLParser } from "fast-xml-parser";
import {
  field,
  fields,
  list,
  plain,
  shortHash,
  strings,
  type Collector,
} from "./tool-collector.ts";

const QUIET_SEVERITIES = new Set(["none", "silent", "suggestion"]);
const SEVERITY_KEY =
  /^(?:dotnet_diagnostic\.(?<id>[^.]+)|dotnet_analyzer_diagnostic(?:\.(?<category>[^.]+))?)\.severity$/u;

function isEditorconfigBlank(line: string): boolean {
  return line === "" || line.startsWith("#") || line.startsWith(";");
}

/** The entry one `key = value` line records in `section`, if any. */
function editorconfigSetting(
  line: string,
  section: string,
): string | undefined {
  const [key = "", value = ""] = line.split("=").map((part) => part.trim());
  const match = SEVERITY_KEY.exec(key)?.groups;
  if (match !== undefined && QUIET_SEVERITIES.has(value.toLowerCase())) {
    const id = match["id"] ?? match["category"] ?? "all";
    return `severity ${id} ${value} @ ${section}`;
  }
  if (key === "generated_code" && value.toLowerCase() === "true") {
    return `generated-code @ ${section}`;
  }
  return undefined;
}

function editorconfigEntries(text: string): string[] {
  const entries: string[] = [];
  let section = "*";
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (isEditorconfigBlank(line)) {
      continue;
    }
    const header = /^\[(?<glob>.*)\]$/u.exec(line)?.groups?.["glob"];
    if (header !== undefined) {
      section = header;
      continue;
    }
    const entry = editorconfigSetting(line, section);
    if (entry !== undefined) {
      entries.push(entry);
    }
  }
  return entries;
}

/**
 * `.editorconfig`: analyzer severities lowered to none, silent or suggestion,
 * and sections marked `generated_code`. `warning` is not recorded: the
 * repository builds with TreatWarningsAsErrors, and turning that off is an
 * MSBuild entry.
 */
export const editorconfig: Collector = {
  family: "editorconfig",
  pathspecs: ["*.editorconfig"],
  file: /(?:^|\/)\.editorconfig$/u,
  entries: (_path, text) => plain(editorconfigEntries(text)),
};

const MSBUILD_LISTS = new Set(["NoWarn", "WarningsNotAsErrors"]);
const MSBUILD_RELAXED: ReadonlyMap<string, string> = new Map([
  ["TreatWarningsAsErrors", "false"],
  ["CodeAnalysisTreatWarningsAsErrors", "false"],
  ["EnforceCodeStyleInBuild", "false"],
  ["EnableNETAnalyzers", "false"],
  ["RunAnalyzers", "false"],
  ["RunAnalyzersDuringBuild", "false"],
  ["Nullable", "disable"],
  ["AnalysisMode", "none"],
  ["AnalysisLevel", "none"],
]);

function msbuildProperties(node: unknown): [string, string][] {
  return fields(node).flatMap(([name, value]) =>
    list(value).flatMap((item): [string, string][] =>
      typeof item === "string" || typeof item === "number"
        ? [[name, String(item)]]
        : msbuildProperties(item),
    ),
  );
}

/** The entries one MSBuild property records: list codes or a relaxed value. */
function msbuildEntries(name: string, value: string): string[] {
  if (MSBUILD_LISTS.has(name)) {
    return value
      .split(/[;,]/u)
      .map((part) => part.trim())
      .filter((code) => code !== "" && !code.startsWith("$("))
      .map((code) => `${name} ${code}`);
  }
  return MSBUILD_RELAXED.get(name) === value.trim().toLowerCase()
    ? [`${name} ${value.trim()}`]
    : [];
}

/** MSBuild: `NoWarn`, `WarningsNotAsErrors`, analyzers or nullability off. */
export const msbuild: Collector = {
  family: "msbuild",
  pathspecs: ["*.csproj", "*.fsproj", "*.vbproj", "*.props", "*.targets"],
  file: /\.(?:csproj|fsproj|vbproj|props|targets)$/u,
  entries: (_path, text) => {
    const parser = new XMLParser({
      ignoreAttributes: true,
      parseTagValue: false,
    });
    return plain(
      msbuildProperties(parser.parse(text)).flatMap(([name, value]) =>
        msbuildEntries(name, value),
      ),
    );
  },
};

const PMD_ARRAYS = new Set(["rule", "exclude", "exclude-pattern", "property"]);
const PMD_SUPPRESSIONS = new Set([
  "violationSuppressXPath",
  "violationSuppressRegex",
]);

/** An XML attribute's text; a missing one is an error in the ruleset. */
function attribute(node: unknown, name: string): string {
  const value = field(node, `@_${name}`);
  if (typeof value !== "string") {
    throw new TypeError(`PMD ruleset element without a ${name} attribute`);
  }
  return value;
}

function pmdRuleEntries(rule: unknown): string[] {
  const ref =
    field(rule, "@_ref") === undefined
      ? attribute(rule, "name")
      : attribute(rule, "ref");
  const name = ref.split("/").at(-1) ?? ref;
  const excludes = list(field(rule, "exclude")).map(
    (exclude) => `exclude ${attribute(exclude, "name")} from ${ref}`,
  );
  const suppressions = list(field(field(rule, "properties"), "property"))
    .filter((property) => PMD_SUPPRESSIONS.has(attribute(property, "name")))
    .map(
      (property) =>
        `${attribute(property, "name")} ${name} ${shortHash(attribute(property, "value"))}`,
    );
  return [...excludes, ...suppressions];
}

/** PMD ruleset: excluded paths and rules, and violation-suppress properties. */
export const pmd: Collector = {
  family: "pmd",
  pathspecs: ["*ruleset*.xml"],
  file: /(?:^|\/)[^/]*ruleset[^/]*\.xml$/u,
  entries: (_path, text) => {
    const parser = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: "@_",
      isArray: (name) => PMD_ARRAYS.has(name),
    });
    const ruleset = field(parser.parse(text), "ruleset");
    return plain([
      ...strings(field(ruleset, "exclude-pattern")).map(
        (pattern) => `exclude-pattern ${pattern}`,
      ),
      ...list(field(ruleset, "rule")).flatMap((rule) => pmdRuleEntries(rule)),
    ]);
  },
};

function allowedLints(lints: unknown): string[] {
  return fields(lints).flatMap(([tool, table]) =>
    fields(table)
      .filter(([, level]) => (field(level, "level") ?? level) === "allow")
      .map(([lint]) => `allow ${tool}::${lint}`),
  );
}

/** Cargo `[lints]` and `[workspace.lints]`: every lint set to `allow`. */
export const cargo: Collector = {
  family: "cargo",
  pathspecs: ["*Cargo.toml"],
  file: /(?:^|\/)Cargo\.toml$/u,
  entries: (_path, text) => {
    const manifest: unknown = Bun.TOML.parse(text);
    return plain([
      ...allowedLints(field(manifest, "lints")),
      ...allowedLints(field(field(manifest, "workspace"), "lints")).map(
        (entry) => `workspace ${entry}`,
      ),
    ]);
  },
};

function perFileIgnores(table: unknown): string[] {
  return fields(table).flatMap(([glob, rules]) =>
    strings(rules).map((rule) => `per-file-ignore ${rule} @ ${glob}`),
  );
}

function ruffEntries(config: unknown): string[] {
  const lint = field(config, "lint");
  return [
    ...strings(field(config, "exclude")).map((p) => `exclude ${p}`),
    ...strings(field(config, "extend-exclude")).map((p) => `exclude ${p}`),
    ...strings(field(lint, "exclude")).map((p) => `lint-exclude ${p}`),
    ...[config, lint].flatMap((table) =>
      ["ignore", "extend-ignore"].flatMap((key) =>
        strings(field(table, key)).map((rule) => `ignore ${rule}`),
      ),
    ),
    ...[config, lint].flatMap((table) =>
      ["per-file-ignores", "extend-per-file-ignores"].flatMap((key) =>
        perFileIgnores(field(table, key)),
      ),
    ),
    ...strings(field(field(config, "format"), "exclude")).map(
      (p) => `format-exclude ${p}`,
    ),
  ];
}

/** ruff: excluded paths, ignored rules, per-file ignores, format excludes. */
export const ruff: Collector = {
  family: "ruff",
  pathspecs: ["*ruff.toml"],
  file: /(?:^|\/)\.?ruff\.toml$/u,
  entries: (_path, text) => plain(ruffEntries(Bun.TOML.parse(text))),
};

const PYRIGHT_QUIET = new Set([false, "none", "warning", "information"]);

function pyrightEntries(config: unknown): string[] {
  const mode = field(config, "typeCheckingMode");
  return [
    ...strings(field(config, "exclude")).map((p) => `exclude ${p}`),
    ...strings(field(config, "ignore")).map((p) => `ignore ${p}`),
    ...(typeof mode === "string" && mode !== "strict"
      ? [`typeCheckingMode ${mode}`]
      : []),
    ...(field(config, "enableTypeIgnoreComments") === true
      ? ["enableTypeIgnoreComments true"]
      : []),
    ...fields(config)
      .filter(
        ([key, value]) =>
          key.startsWith("report") &&
          (typeof value === "string" || typeof value === "boolean") &&
          PYRIGHT_QUIET.has(value),
      )
      .map(([key, value]) => `${key} ${String(value)}`),
  ];
}

/** pyright: excluded and ignored paths, a weaker mode, quieted reports. */
export const pyright: Collector = {
  family: "pyright",
  pathspecs: ["*pyrightconfig.json"],
  file: /(?:^|\/)pyrightconfig\.json$/u,
  entries: (_path, text) => plain(pyrightEntries(Bun.JSONC.parse(text))),
};

/** `[tool.ruff]` and `[tool.pyright]` in a `pyproject.toml`. */
export const pyproject: Collector = {
  family: "python",
  pathspecs: ["*pyproject.toml"],
  file: /(?:^|\/)pyproject\.toml$/u,
  entries: (_path, text) => {
    const tool = field(Bun.TOML.parse(text), "tool");
    const ruffTable = field(tool, "ruff");
    const pyrightTable = field(tool, "pyright");
    return plain([
      ...(ruffTable === undefined
        ? []
        : ruffEntries(ruffTable).map((entry) => `ruff ${entry}`)),
      ...(pyrightTable === undefined
        ? []
        : pyrightEntries(pyrightTable).map((entry) => `pyright ${entry}`)),
    ]);
  },
};
