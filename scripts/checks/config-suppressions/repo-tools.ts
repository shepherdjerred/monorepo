/**
 * Collectors for the repository-wide tool configs: markdownlint, oxfmt,
 * jscpd, knip, gitleaks, Trivy, ShellCheck, and the language-coverage
 * exemptions (whose reasons live in the file and are not copied).
 */

import { parse } from "yaml";
import {
  field,
  fields,
  list,
  plain,
  strings,
  type Collector,
} from "./tool-collector.ts";

function markdownlintEntries(config: unknown): string[] {
  return fields(config).flatMap(([rule, value]) => {
    if (value === false) return [`off ${rule}`];
    if (typeof value === "object" && value !== null) {
      return [`options ${rule} ${JSON.stringify(value)}`];
    }
    return [];
  });
}

/**
 * markdownlint: rules switched off or given options, ignored globs, and
 * inline `<!-- markdownlint-disable -->` comments left allowed.
 */
export const markdownlint: Collector = {
  family: "markdownlint",
  pathspecs: ["*.markdownlint*"],
  file: /(?:^|\/)\.markdownlint(?:-cli2)?\.(?:jsonc?|ya?ml)$/u,
  entries: (path, text) => {
    const parsed: unknown = /\.ya?ml$/u.test(path)
      ? parse(text)
      : Bun.JSONC.parse(text);
    if (!path.includes("markdownlint-cli2")) {
      return plain(markdownlintEntries(parsed));
    }
    return plain([
      ...markdownlintEntries(field(parsed, "config")),
      ...strings(field(parsed, "ignores")).map((glob) => `ignore ${glob}`),
      ...(field(parsed, "noInlineConfig") === true
        ? []
        : ["inline-config allowed"]),
    ]);
  },
};

/** oxfmt: every ignore pattern, re-inclusions (`!`) among them. */
export const oxfmt: Collector = {
  family: "oxfmt",
  pathspecs: ["*.oxfmtrc.json", "*.oxfmtrc.jsonc"],
  file: /(?:^|\/)\.oxfmtrc\.jsonc?$/u,
  entries: (_path, text) =>
    plain(
      strings(field(Bun.JSONC.parse(text), "ignorePatterns")).map(
        (pattern) => `ignore ${pattern}`,
      ),
    ),
};

/**
 * jscpd: ignored globs and, for each scan in `.jscpd-languages.json`, the code
 * patterns and comments its languages ignore.
 */
export const jscpd: Collector = {
  family: "jscpd",
  pathspecs: ["*.jscpd.json", "*.jscpd-languages.json"],
  file: /(?:^|\/)\.jscpd(?:-languages)?\.json$/u,
  entries: (_path, text) => {
    const config: unknown = Bun.JSONC.parse(text);
    return plain([
      ...strings(field(config, "ignore")).map((glob) => `ignore ${glob}`),
      ...list(field(config, "scans")).flatMap((scan) => {
        const languages = fields(field(scan, "languages"))
          .map(([language]) => language)
          .join(",");
        return [
          ...strings(field(scan, "ignorePattern")).map(
            (pattern) => `ignore-pattern ${pattern} @ ${languages}`,
          ),
          ...(field(scan, "skipComments") === true
            ? [`skip-comments @ ${languages}`]
            : []),
        ];
      }),
    ]);
  },
};

function knipScopeEntries(scope: string, config: unknown): string[] {
  return fields(config).flatMap(([key, value]) => {
    if (key.startsWith("ignore")) {
      return list(value).map(
        (item) =>
          `${key} ${typeof item === "string" ? item : JSON.stringify(item)} @ ${scope}`,
      );
    }
    return scope === "." && value === false ? [`${key} false`] : [];
  });
}

/**
 * knip: every `ignore*` entry at the top level and per workspace, rules set
 * to `off` or `warn`, and plugins switched off (`"<plugin>": false`).
 */
export const knip: Collector = {
  family: "knip",
  pathspecs: ["*knip.json", "*knip.jsonc", "*.knip.json", "*.knip.jsonc"],
  file: /(?:^|\/)\.?knip\.jsonc?$/u,
  entries: (_path, text) => {
    const config: unknown = Bun.JSONC.parse(text);
    return plain([
      ...knipScopeEntries(".", config),
      ...fields(field(config, "workspaces")).flatMap(([scope, workspace]) =>
        knipScopeEntries(scope, workspace),
      ),
      ...fields(field(config, "rules"))
        .filter(([, level]) => level === "off" || level === "warn")
        .map(([rule, level]) => `rule ${rule} ${String(level)}`),
    ]);
  },
};

function allowlistEntries(prefix: string, allowlist: unknown): string[] {
  return [
    ...strings(field(allowlist, "paths")).map((p) => `${prefix}path ${p}`),
    ...strings(field(allowlist, "regexes")).map((r) => `${prefix}regex ${r}`),
    ...strings(field(allowlist, "stopwords")).map(
      (w) => `${prefix}stopword ${w}`,
    ),
    ...strings(field(allowlist, "commits")).map((c) => `${prefix}commit ${c}`),
  ];
}

/** gitleaks: allowlisted paths, regexes, stopwords, commits; disabled rules. */
export const gitleaks: Collector = {
  family: "gitleaks",
  pathspecs: ["*gitleaks.toml"],
  file: /(?:^|\/)\.?gitleaks\.toml$/u,
  entries: (_path, text) => {
    const config: unknown = Bun.TOML.parse(text);
    return plain([
      ...[...list(field(config, "allowlists")), field(config, "allowlist")]
        .filter((allowlist) => allowlist !== undefined)
        .flatMap((allowlist) => allowlistEntries("allowlist ", allowlist)),
      ...list(field(config, "rules")).flatMap((rule) =>
        [...list(field(rule, "allowlists")), field(rule, "allowlist")].flatMap(
          (allowlist) =>
            allowlist === undefined
              ? []
              : allowlistEntries(
                  `rule ${String(field(rule, "id"))} allowlist `,
                  allowlist,
                ),
        ),
      ),
      ...strings(field(field(config, "extend"), "disabledRules")).map(
        (rule) => `disabled-rule ${rule}`,
      ),
    ]);
  },
};

function contentLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
}

/** Trivy: every ignored finding. */
export const trivyignore: Collector = {
  family: "trivy",
  pathspecs: ["*.trivyignore"],
  file: /(?:^|\/)\.trivyignore$/u,
  entries: (_path, text) =>
    plain(contentLines(text).map((line) => `ignore ${line}`)),
};

/** ShellCheck rc files: disabled checks and a raised minimum severity. */
export const shellcheckrc: Collector = {
  family: "shellcheck",
  pathspecs: ["*.shellcheckrc"],
  file: /(?:^|\/)\.shellcheckrc$/u,
  entries: (_path, text) =>
    plain(
      contentLines(text).flatMap((line) => {
        const [key = "", value = ""] = line.split("=").map((s) => s.trim());
        if (key === "disable") {
          return value.split(",").map((code) => `disable ${code.trim()}`);
        }
        return key === "severity" && value !== "style"
          ? [`severity ${value}`]
          : [];
      }),
    ),
};

/**
 * Language-coverage exemptions: each glob and aspect no tool reads. The file
 * states every reason, so the baseline references it rather than copying.
 */
export const languageCoverage: Collector = {
  family: "language-coverage",
  pathspecs: ["scripts/checks/language-coverage/exemptions.json"],
  file: /^scripts\/checks\/language-coverage\/exemptions\.json$/u,
  entries: (_path, text) =>
    new Map(
      list(field(JSON.parse(text), "exemptions")).map((exemption) => {
        const reason = field(exemption, "reason");
        return [
          `exempt ${String(field(exemption, "aspect"))} ${String(field(exemption, "pattern"))}`,
          typeof reason === "string" && reason.trim() !== ""
            ? reason
            : undefined,
        ];
      }),
    ),
};
