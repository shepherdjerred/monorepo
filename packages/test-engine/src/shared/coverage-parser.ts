import type { CoverageFormat, CoverageSummary } from "./ingest-schema.ts";

function parseNonNegativeInt(raw: string): number {
  const parsed = Number.parseInt(raw.trim(), 10);
  return !Number.isFinite(parsed) || parsed < 0 ? 0 : parsed;
}

type LcovRecord = {
  lf: number | null;
  lh: number | null;
  fnf: number | null;
  fnh: number | null;
  brf: number | null;
  brh: number | null;
  daTotal: number;
  daCovered: number;
  fndaTotal: number;
  fndaCovered: number;
  brdaTotal: number;
  brdaCovered: number;
};

function emptyLcovRecord(): LcovRecord {
  return {
    lf: null,
    lh: null,
    fnf: null,
    fnh: null,
    brf: null,
    brh: null,
    daTotal: 0,
    daCovered: 0,
    fndaTotal: 0,
    fndaCovered: 0,
    brdaTotal: 0,
    brdaCovered: 0,
  };
}

function recordHasData(record: LcovRecord): boolean {
  return (
    record.lf !== null ||
    record.lh !== null ||
    record.fnf !== null ||
    record.fnh !== null ||
    record.brf !== null ||
    record.brh !== null ||
    record.daTotal > 0 ||
    record.fndaTotal > 0 ||
    record.brdaTotal > 0
  );
}

function applyLcovTag(current: LcovRecord, tag: string, value: string): void {
  switch (tag) {
    case "LF":
      current.lf = parseNonNegativeInt(value);
      break;
    case "LH":
      current.lh = parseNonNegativeInt(value);
      break;
    case "FNF":
      current.fnf = parseNonNegativeInt(value);
      break;
    case "FNH":
      current.fnh = parseNonNegativeInt(value);
      break;
    case "BRF":
      current.brf = parseNonNegativeInt(value);
      break;
    case "BRH":
      current.brh = parseNonNegativeInt(value);
      break;
    case "DA": {
      const hits = parseNonNegativeInt(value.split(",")[1] ?? "0");
      current.daTotal += 1;
      if (hits > 0) current.daCovered += 1;
      break;
    }
    case "FNDA": {
      const hits = parseNonNegativeInt(value.split(",")[0] ?? "0");
      current.fndaTotal += 1;
      if (hits > 0) current.fndaCovered += 1;
      break;
    }
    case "BRDA": {
      const taken = (value.split(",")[3] ?? "").trim();
      current.brdaTotal += 1;
      if (taken !== "-" && parseNonNegativeInt(taken) > 0) {
        current.brdaCovered += 1;
      }
      break;
    }
    default:
      break;
  }
}

/**
 * Parses an LCOV (`lcov.info`) report into aggregate line, function, and branch
 * coverage counts. Prefers per-file summary directives (`LF`/`LH`, `FNF`/`FNH`,
 * `BRF`/`BRH`) and falls back to counting raw `DA`/`FNDA`/`BRDA` records when
 * summary directives are omitted.
 */
export function parseLcov(content: string): CoverageSummary {
  const totals = {
    linesTotal: 0,
    linesCovered: 0,
    functionsTotal: 0,
    functionsCovered: 0,
    branchesTotal: 0,
    branchesCovered: 0,
  };

  let current = emptyLcovRecord();
  const flush = (): void => {
    if (!recordHasData(current)) return;
    totals.linesTotal += current.lf ?? current.daTotal;
    totals.linesCovered += current.lh ?? current.daCovered;
    totals.functionsTotal += current.fnf ?? current.fndaTotal;
    totals.functionsCovered += current.fnh ?? current.fndaCovered;
    totals.branchesTotal += current.brf ?? current.brdaTotal;
    totals.branchesCovered += current.brh ?? current.brdaCovered;
    current = emptyLcovRecord();
  };

  for (const rawLine of content.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    if (line === "end_of_record") {
      flush();
      continue;
    }
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    applyLcovTag(current, line.slice(0, colon), line.slice(colon + 1));
  }

  flush();
  return totals;
}

/**
 * Parses a Go `coverage.out` profile (`go test -coverprofile=coverage.out`).
 * Each entry has the form `<file>:<start>,<end> <numStmt> <count>`; statement
 * counts map to `linesTotal` / `linesCovered`. Go cover profiles do not emit
 * separate function or branch tables, so those counts are 0.
 */
export function parseGoCoverage(content: string): CoverageSummary {
  let linesTotal = 0;
  let linesCovered = 0;

  for (const rawLine of content.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("mode:")) {
      continue;
    }
    const parts = line.split(/\s+/u);
    if (parts.length < 3) {
      continue;
    }
    const statements = parseNonNegativeInt(parts[1] ?? "0");
    const count = parseNonNegativeInt(parts[2] ?? "0");
    linesTotal += statements;
    if (count > 0) {
      linesCovered += statements;
    }
  }

  return {
    linesTotal,
    linesCovered,
    functionsTotal: 0,
    functionsCovered: 0,
    branchesTotal: 0,
    branchesCovered: 0,
  };
}

function readXmlAttribute(tag: string, name: string): string | null {
  const pattern = new RegExp(String.raw`\b${name}=["']([^"']*)["']`, "u");
  const match = pattern.exec(tag);
  return match?.[1] ?? null;
}

function parseConditionBranches(condition: string | null): {
  readonly covered: number;
  readonly total: number;
} {
  if (condition === null) {
    return { covered: 0, total: 0 };
  }
  const frac = /\((\d+)\/(\d+)\)/u.exec(condition);
  if (frac === null) {
    return { covered: 0, total: 0 };
  }
  return {
    covered: parseNonNegativeInt(frac[1] ?? "0"),
    total: parseNonNegativeInt(frac[2] ?? "0"),
  };
}

function parseCoberturaLineFallback(
  content: string,
  includeBranches: boolean,
): {
  readonly linesTotal: number;
  readonly linesCovered: number;
  readonly branchesTotal: number;
  readonly branchesCovered: number;
} {
  let linesTotal = 0;
  let linesCovered = 0;
  let branchesTotal = 0;
  let branchesCovered = 0;

  for (const match of content.matchAll(/<line\b[^>]*>/gu)) {
    const tag = match[0];
    const hits = parseNonNegativeInt(readXmlAttribute(tag, "hits") ?? "0");
    linesTotal += 1;
    if (hits > 0) linesCovered += 1;
    if (includeBranches) {
      const branches = parseConditionBranches(
        readXmlAttribute(tag, "condition-coverage"),
      );
      branchesCovered += branches.covered;
      branchesTotal += branches.total;
    }
  }

  return { linesTotal, linesCovered, branchesTotal, branchesCovered };
}

function isCoberturaMethodCovered(attrs: string, body: string): boolean {
  const lineRateAttr = readXmlAttribute(attrs, "line-rate");
  if (lineRateAttr !== null) {
    const rate = Number.parseFloat(lineRateAttr);
    return Number.isFinite(rate) && rate > 0;
  }
  return /<line\b[^>]+hits=["'][1-9]\d*["']/u.test(body);
}

function parseCoberturaMethods(content: string): {
  readonly functionsTotal: number;
  readonly functionsCovered: number;
} {
  let functionsTotal = 0;
  let functionsCovered = 0;
  for (const match of content.matchAll(
    /<method\b([^>]*)>([\s\S]*?)<\/method>/gu,
  )) {
    functionsTotal += 1;
    if (isCoberturaMethodCovered(match[1] ?? "", match[2] ?? "")) {
      functionsCovered += 1;
    }
  }
  return { functionsTotal, functionsCovered };
}

/**
 * Parses a Cobertura XML report (e.g. .NET Coverlet / `coverage.cobertura.xml`).
 * Reads `lines-valid`/`lines-covered` and `branches-valid`/`branches-covered`
 * from `<coverage>` when present (falling back to `<line>` tags), and computes
 * function coverage from `<method>` elements.
 */
export function parseCoberturaXml(content: string): CoverageSummary {
  const coverageTag = /<coverage\b[^>]*>/u.exec(content)?.[0] ?? "";
  const attrLinesValid = readXmlAttribute(coverageTag, "lines-valid");
  const attrLinesCovered = readXmlAttribute(coverageTag, "lines-covered");
  const attrBranchesValid = readXmlAttribute(coverageTag, "branches-valid");
  const attrBranchesCovered = readXmlAttribute(coverageTag, "branches-covered");

  const hasLineAttrs = attrLinesValid !== null && attrLinesCovered !== null;
  const hasBranchAttrs =
    attrBranchesValid !== null && attrBranchesCovered !== null;

  const fallback = hasLineAttrs
    ? null
    : parseCoberturaLineFallback(content, !hasBranchAttrs);

  const linesTotal =
    fallback === null
      ? parseNonNegativeInt(attrLinesValid ?? "0")
      : fallback.linesTotal;
  const linesCovered =
    fallback === null
      ? parseNonNegativeInt(attrLinesCovered ?? "0")
      : fallback.linesCovered;
  const branchesTotal = hasBranchAttrs
    ? parseNonNegativeInt(attrBranchesValid)
    : (fallback?.branchesTotal ?? 0);
  const branchesCovered = hasBranchAttrs
    ? parseNonNegativeInt(attrBranchesCovered)
    : (fallback?.branchesCovered ?? 0);

  const methods = parseCoberturaMethods(content);

  return {
    linesTotal,
    linesCovered,
    functionsTotal: methods.functionsTotal,
    functionsCovered: methods.functionsCovered,
    branchesTotal,
    branchesCovered,
  };
}

export function parseCoverage(
  format: CoverageFormat,
  content: string,
): CoverageSummary {
  switch (format) {
    case "lcov":
      return parseLcov(content);
    case "go":
      return parseGoCoverage(content);
    case "cobertura":
      return parseCoberturaXml(content);
  }
}
