#!/usr/bin/env bun
/**
 * Permanent CI guard blocking new references to retired services (Linear,
 * PostHog, PagerDuty, Sentry SaaS, Bugsink, ChartMuseum) with a shrink-only
 * G41 allowlist in `config/retired-services.json`.
 */

import path from "node:path";
import { minimatch } from "minimatch";
import { z } from "zod";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const RULE_IDS = [
  "linear",
  "posthog",
  "pagerduty",
  "sentry",
  "bugsink",
  "chartmuseum",
] as const;

type RetiredServiceId = (typeof RULE_IDS)[number];
type RetiredServiceRule = Readonly<{
  id: RetiredServiceId;
  service: string;
  replacement: string;
  pattern: RegExp;
  gitGrepPatterns: readonly string[];
}>;

const RETIRED_SERVICE_RULES: readonly RetiredServiceRule[] = [
  {
    id: "linear",
    service: "Linear",
    replacement:
      "Use first-party Tracker (packages/tracker, `toolkit tracker`) instead of retired Linear.",
    pattern: /\b(?:linear\.app|LINEAR_API_KEY|LINEAR_TEAM_ID)\b|@linear\/sdk/gi,
    gitGrepPatterns: [
      String.raw`linear\.app`,
      "LINEAR_API_KEY",
      "LINEAR_TEAM_ID",
      "@linear/sdk",
    ],
  },
  {
    id: "posthog",
    service: "PostHog",
    replacement:
      "Use first-party Analytics (packages/analytics, `@shepherdjerred/analytics-client`, t.sjer.red) instead of retired PostHog.",
    pattern: /\bposthog\b|j\.sjer\.red|\/static\/array\.js/gi,
    gitGrepPatterns: [
      "posthog",
      String.raw`j\.sjer\.red`,
      String.raw`/static/array\.js`,
    ],
  },
  {
    id: "pagerduty",
    service: "PagerDuty",
    replacement:
      "Use first-party Incidents (packages/incidents, `toolkit incident`) instead of retired PagerDuty.",
    pattern: /\bpagerduty\b|PAGERDUTY_/gi,
    gitGrepPatterns: ["pagerduty"],
  },
  {
    id: "sentry",
    service: "Sentry SaaS",
    replacement:
      "Use first-party Errors (packages/errors, logging.sjer.red, ERRORS_DSN) instead of retired Sentry SaaS.",
    pattern:
      /\b(?:sentry\.io|SENTRY_DSN|SENTRY_AUTH_TOKEN|SENTRY_ORG|SENTRY_PROJECT)\b/gi,
    gitGrepPatterns: [
      String.raw`sentry\.io`,
      "SENTRY_DSN",
      "SENTRY_AUTH_TOKEN",
      "SENTRY_ORG",
      "SENTRY_PROJECT",
    ],
  },
  {
    id: "bugsink",
    service: "Bugsink",
    replacement:
      "Use first-party Errors (packages/errors, logging.sjer.red, ERRORS_DSN) instead of retired Bugsink.",
    pattern:
      /bugsink\.sjer\.red|\bBUGSINK_(?:DSN|API_KEY|TOKEN|URL|HOST)\b|\bcollectOpsBugsink\b/gi,
    gitGrepPatterns: [
      String.raw`bugsink\.sjer\.red`,
      "BUGSINK_(DSN|API_KEY|TOKEN|URL|HOST)",
      "collectOpsBugsink",
    ],
  },
  {
    id: "chartmuseum",
    service: "ChartMuseum",
    replacement:
      "Use first-party Charts (packages/charts) or OCI registries instead of retired ChartMuseum.",
    pattern: /\bchartmuseum\b|CHARTMUSEUM_/gi,
    gitGrepPatterns: ["chartmuseum"],
  },
];

const AllowlistGroupSchema = z
  .strictObject({
    rule: z.enum(RULE_IDS),
    category: z.enum([
      "g41-live-contract",
      "historical",
      "negative-test",
      "guard-self",
    ]),
    reason: z.string().trim().min(1),
    removalCondition: z.string().trim().min(1),
    paths: z.array(z.string().trim().min(1)).optional(),
    patterns: z.array(z.string().trim().min(1)).optional(),
  })
  .refine(
    (e) => (e.paths?.length ?? 0) > 0 || (e.patterns?.length ?? 0) > 0,
    "Allowlist group must declare at least one path or pattern",
  );

const AllowlistFileSchema = z.strictObject({
  version: z.literal(1),
  allow: z.array(AllowlistGroupSchema),
});

type AllowlistGroup = z.infer<typeof AllowlistGroupSchema>;
type ScannedFile = Readonly<{ path: string; text: string }>;
type RetiredServicesReport = Readonly<{
  ok: boolean;
  scannedFiles: number;
  allowlistedCount: number;
  violations: readonly Readonly<{
    rule: RetiredServiceId;
    path: string;
    markers: readonly string[];
    message: string;
  }>[];
  staleAllowlist: readonly string[];
  invalidAllowlist: readonly string[];
}>;

const SELF_EXCLUDES = [
  "config/retired-services.json",
  "scripts/checks/retired-services/",
] as const;

const GIT_GREP_EXCLUDES = [
  ":(exclude)bun.lock",
  ":(exclude)*.lock",
  ":(exclude)sandbox/**",
  ":(exclude)**/generated/**",
  ":(exclude).agents/skills/**",
  ":(exclude)packages/dotfiles/dot_agents/skills/**",
  ":(exclude)config/retired-services.json",
  ":(exclude)scripts/checks/retired-services/**",
] as const;

const normalizePath = (p: string): string => p.replaceAll("\\", "/");

function parseAllowlist(raw: unknown): readonly AllowlistGroup[] {
  return AllowlistFileSchema.parse(raw).allow;
}
function indexAllowlist(groups: readonly AllowlistGroup[]) {
  const exactByRule = new Map<RetiredServiceId, Set<string>>();
  const patternsByRule = new Map<RetiredServiceId, string[]>();
  const invalidAllowlist: string[] = [];

  for (const group of groups) {
    const exact = exactByRule.get(group.rule) ?? new Set<string>();
    exactByRule.set(group.rule, exact);
    for (const rawPath of group.paths ?? []) {
      const rel = normalizePath(rawPath);
      if (exact.has(rel)) {
        invalidAllowlist.push(
          `Duplicate allowlist entry for ${group.rule}: ${rel}`,
        );
      }
      exact.add(rel);
    }
    const pats = patternsByRule.get(group.rule) ?? [];
    patternsByRule.set(group.rule, pats);
    pats.push(...(group.patterns ?? []));
  }
  return { exactByRule, patternsByRule, invalidAllowlist };
}

function collectObserved(
  files: readonly ScannedFile[],
  rules: readonly RetiredServiceRule[],
) {
  const observedByRule = new Map<RetiredServiceId, Map<string, string[]>>();
  for (const rule of rules) observedByRule.set(rule.id, new Map());
  for (const file of files) {
    const rel = normalizePath(file.path);
    if (SELF_EXCLUDES.some((p) => rel === p || rel.startsWith(p))) continue;
    for (const rule of rules) {
      const matcher = new RegExp(rule.pattern.source, rule.pattern.flags);
      const markers = [
        ...new Set([...file.text.matchAll(matcher)].map((m) => m[0])),
      ].toSorted();
      if (markers.length > 0) observedByRule.get(rule.id)?.set(rel, markers);
    }
  }
  return observedByRule;
}

function evaluateRule(
  rule: RetiredServiceRule,
  observed: ReadonlyMap<string, readonly string[]>,
  exact: ReadonlySet<string>,
  patterns: readonly string[],
) {
  const violations: RetiredServicesReport["violations"][number][] = [];
  const staleAllowlist: string[] = [];
  const matchedPatterns = new Set<string>();
  let allowlistedCount = 0;

  for (const [rel, markers] of [...observed.entries()].toSorted(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const matchedPat = patterns.find((pat) =>
      minimatch(rel, pat, { dot: true }),
    );
    if (matchedPat !== undefined || exact.has(rel)) {
      allowlistedCount += 1;
      if (matchedPat !== undefined) matchedPatterns.add(matchedPat);
      continue;
    }
    violations.push({
      rule: rule.id,
      path: rel,
      markers,
      message: `${rel}: retired ${rule.service} reference (${markers.join(", ")}). ${rule.replacement} If this is a G41 live contract or negative test, document it in config/retired-services.json.`,
    });
  }
  for (const rel of [...exact].toSorted()) {
    if (!observed.has(rel)) {
      staleAllowlist.push(
        `stale allowlist entry: ${rule.id} -> ${rel} (no longer matches; remove from config/retired-services.json)`,
      );
    }
  }
  for (const pat of patterns) {
    if (!matchedPatterns.has(pat)) {
      staleAllowlist.push(
        `stale allowlist pattern: ${rule.id} -> ${pat} (matched 0 files; remove from config/retired-services.json)`,
      );
    }
  }
  return { allowlistedCount, violations, staleAllowlist };
}

function evaluateRetiredServices(input: {
  readonly files: readonly ScannedFile[];
  readonly allowlist: readonly AllowlistGroup[];
  readonly ruleIds?: readonly RetiredServiceId[];
}): RetiredServicesReport {
  const selectedIds = new Set(input.ruleIds ?? RULE_IDS);
  const rules = RETIRED_SERVICE_RULES.filter((r) => selectedIds.has(r.id));
  const { exactByRule, patternsByRule, invalidAllowlist } = indexAllowlist(
    input.allowlist.filter((g) => selectedIds.has(g.rule)),
  );
  const observedByRule = collectObserved(input.files, rules);
  const violations: RetiredServicesReport["violations"][number][] = [];
  const staleAllowlist: string[] = [];
  let allowlistedCount = 0;
  for (const rule of rules) {
    const res = evaluateRule(
      rule,
      observedByRule.get(rule.id) ?? new Map(),
      exactByRule.get(rule.id) ?? new Set(),
      patternsByRule.get(rule.id) ?? [],
    );
    allowlistedCount += res.allowlistedCount;
    violations.push(...res.violations);
    staleAllowlist.push(...res.staleAllowlist);
  }
  const ok =
    violations.length === 0 &&
    staleAllowlist.length === 0 &&
    invalidAllowlist.length === 0;
  return {
    ok,
    scannedFiles: input.files.length,
    allowlistedCount,
    violations,
    staleAllowlist,
    invalidAllowlist,
  };
}

async function scanGitCandidates(
  root: string,
  rules: readonly RetiredServiceRule[],
): Promise<ScannedFile[]> {
  const combined = rules.flatMap((r) => r.gitGrepPatterns).join("|");
  const proc = Bun.spawnSync(
    ["git", "grep", "-liI", "-E", "-z", combined, "--", ...GIT_GREP_EXCLUDES],
    { cwd: root, stdout: "pipe", stderr: "pipe", windowsHide: true },
  );
  if (proc.exitCode !== 0 && proc.exitCode !== 1) {
    throw new Error(
      `git grep failed (exit ${String(proc.exitCode)}): ${proc.stderr.toString().trim()}`,
    );
  }
  const paths = proc.stdout
    .toString()
    .split("\0")
    .filter(Boolean)
    .map((entry) => normalizePath(entry))
    .toSorted();

  const files = await Promise.all(
    paths.map(async (rel): Promise<ScannedFile[]> => {
      const target = Bun.file(path.join(root, rel));
      return (await target.exists())
        ? [{ path: rel, text: await target.text() }]
        : [];
    }),
  );
  return files.flat();
}

async function checkRetiredServices(options?: {
  readonly root?: string;
  readonly allowlistPath?: string;
  readonly ruleIds?: readonly RetiredServiceId[];
}): Promise<RetiredServicesReport> {
  const root = options?.root ?? REPO_ROOT;
  const allowlistPath =
    options?.allowlistPath ?? path.join(root, "config/retired-services.json");
  const allowlist = parseAllowlist(await Bun.file(allowlistPath).json());
  const selectedIds = options?.ruleIds ?? RULE_IDS;
  const rules = RETIRED_SERVICE_RULES.filter((r) => selectedIds.includes(r.id));
  const files = await scanGitCandidates(root, rules);
  return evaluateRetiredServices({ files, allowlist, ruleIds: selectedIds });
}

function formatReport(report: RetiredServicesReport): string {
  const header = `check-retired-services: ${report.ok ? "PASS" : "FAIL"} (${String(report.scannedFiles)} candidate files, ${String(report.allowlistedCount)} allowlisted, ${String(report.violations.length)} violation(s), ${String(report.staleAllowlist.length)} stale)`;
  if (report.ok) return header;
  return [
    header,
    ...report.invalidAllowlist.map((x) => `  ✗ ${x}`),
    ...report.violations.map((v) => `  ✗ ${v.message}`),
    ...report.staleAllowlist.map((x) => `  ✗ ${x}`),
  ].join("\n");
}

async function runCli(
  argv: readonly string[],
  options?: {
    readonly root?: string;
    readonly allowlistPath?: string;
    readonly log?: (line: string) => void;
  },
): Promise<number> {
  const json = argv.includes("--json");
  const ruleIdx = argv.indexOf("--rule");
  let ruleIds: readonly RetiredServiceId[] | undefined;
  if (ruleIdx !== -1) {
    const raw = argv[ruleIdx + 1];
    const parsed = z.enum(RULE_IDS).safeParse(raw);
    if (!parsed.success) {
      throw new Error(
        `Unknown --rule "${raw ?? ""}". Expected one of: ${RULE_IDS.join(", ")}`,
      );
    }
    ruleIds = [parsed.data];
  }
  const { root, allowlistPath, log = console.log } = options ?? {};
  const report = await checkRetiredServices({
    ...(root !== undefined && { root }),
    ...(allowlistPath !== undefined && { allowlistPath }),
    ...(ruleIds !== undefined && { ruleIds }),
  });
  log(json ? JSON.stringify(report, null, 2) : formatReport(report));
  return report.ok ? 0 : 1;
}

export const retiredServicesInternal = {
  RETIRED_SERVICE_RULES,
  parseAllowlist,
  evaluateRetiredServices,
  checkRetiredServices,
  formatReport,
  runCli,
} as const;

if (import.meta.main) {
  process.exitCode = await runCli(process.argv.slice(2));
}
