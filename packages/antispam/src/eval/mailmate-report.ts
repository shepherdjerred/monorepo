import { extractEmailAddress } from "@shepherdjerred/antispam/engine/header-utils.ts";
import type {
  AliasClass,
  IncomingEmail,
  ObfuscationFlag,
  VerdictKind,
} from "@shepherdjerred/antispam/engine/types.ts";
import {
  computeEvalMetrics,
  type EvalGroundTruth,
  type EvalResultItem,
} from "./eml-loader.ts";
import type { DiscoveredEml } from "./mailmate-discovery.ts";

const PUBLIC_ALIASES = [
  "contact@",
  "hn@",
  "github@",
  "npm@",
  "auth@",
  "coffee@",
] as const;

export type LoadedSample = {
  readonly discovered: DiscoveredEml;
  readonly email: IncomingEmail;
  readonly groundTruth: EvalGroundTruth;
  readonly isPublicAlias: boolean;
};

export type SanitizedSummaryRow = {
  readonly date: string;
  readonly account: string;
  readonly folder: string;
  readonly aliasClass: AliasClass;
  readonly stage: string;
  readonly verdict: VerdictKind;
  readonly confidence: number;
  readonly obfuscationFlags: readonly ObfuscationFlag[];
  readonly crossAliasSpray: boolean;
};

export function hasPublicAlias(email: IncomingEmail): boolean {
  return [email.deliveredTo ?? "", ...email.toAddresses].some((raw) => {
    const addr = extractEmailAddress(raw);
    return (
      addr !== null && PUBLIC_ALIASES.some((prefix) => addr.startsWith(prefix))
    );
  });
}

export function takeEvenlySpaced<T>(items: readonly T[], count: number): T[] {
  if (items.length <= count) {
    return [...items];
  }
  const selected: T[] = [];
  const step = items.length / count;
  for (let i = 0; i < count; i += 1) {
    const item = items[Math.floor(i * step)];
    if (item !== undefined) {
      selected.push(item);
    }
  }
  return selected;
}

export function selectBalancedSamples(
  spamSamples: readonly LoadedSample[],
  hamSamples: readonly LoadedSample[],
  limit: number,
): LoadedSample[] {
  const targetSpam = Math.floor(limit / 2);
  const targetHam = limit - targetSpam;
  const publicAliasHam = hamSamples.filter((s) => s.isPublicAlias);
  const regularHam = hamSamples.filter((s) => !s.isPublicAlias);
  const chosenPublic = takeEvenlySpaced(
    publicAliasHam,
    Math.min(publicAliasHam.length, Math.ceil(targetHam / 2)),
  );
  return [
    ...takeEvenlySpaced(spamSamples, targetSpam),
    ...chosenPublic,
    ...takeEvenlySpaced(regularHam, targetHam - chosenPublic.length),
  ];
}

export function formatSummaryTable(
  rows: readonly SanitizedSummaryRow[],
): string {
  const lines = [
    "| Date | Account | Folder | AliasClass | Stage | Verdict | Confidence | ObfuscationFlags | CrossAliasSpray |",
    "| --- | --- | --- | --- | --- | --- | ---: | --- | --- |",
    ...rows.map((r) => {
      const flags =
        r.obfuscationFlags.length > 0 ? r.obfuscationFlags.join(",") : "none";
      return `| ${r.date} | ${r.account} | ${r.folder} | ${r.aliasClass} | ${r.stage} | ${r.verdict} | ${r.confidence.toFixed(2)} | ${flags} | ${String(r.crossAliasSpray)} |`;
    }),
  ];
  return lines.join("\n");
}

export function formatMailmateReport(params: {
  readonly hasStage2: boolean;
  readonly sentCount: number;
  readonly spamCount: number;
  readonly hamCount: number;
  readonly evaluatedCount: number;
  readonly metricItems: readonly EvalResultItem[];
  readonly summaryRows: readonly SanitizedSummaryRow[];
}): string {
  const modeLabel = params.hasStage2
    ? "stage0+stage1+stage2 (shadow)"
    : "dry-run (stage0+stage1)";
  return [
    `# MailMate Offline Evaluation (${modeLabel})`,
    "",
    `Discovered: sent=${String(params.sentCount)}, spam=${String(params.spamCount)}, ham=${String(params.hamCount)} | Evaluated: ${String(params.evaluatedCount)}`,
    "",
    "## Aggregate Metrics",
    "",
    computeEvalMetrics(params.metricItems).markdownTable,
    "",
    "## Sanitized Sample Summary",
    "",
    formatSummaryTable(params.summaryRows),
    "",
  ].join("\n");
}
