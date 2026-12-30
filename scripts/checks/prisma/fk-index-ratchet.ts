/**
 * Shrink-only ratchet for unindexed Prisma foreign keys.
 *
 * Parses every `model` block in a Prisma schema and checks that every
 * `@relation(fields: [...])` foreign key column set is covered by a leading
 * index (`@id` / `@unique` on a single-column FK, or `@@index` / `@@unique` /
 * `@@id` whose leading columns contain all FK columns).
 */

import { z } from "zod";

export const FK_INDEX_BASELINE_PATH = "config/prisma-fk-index-baseline.json";

const FkIndexBaselineSchema = z.strictObject({
  entries: z.array(z.string().min(1)),
});

export type FkIndexRatchetResult = {
  readonly unindexedNew: readonly string[];
  readonly staleBaseline: readonly string[];
};

type ForeignKeySpec = {
  readonly field: string;
  readonly cols: readonly string[];
};

/** Returns true when a Prisma schema declares a PostgreSQL datasource. */
export function isPostgresqlSchema(schemaText: string): boolean {
  const withoutComments = stripBlockComments(
    schemaText
      .split(/\r?\n/u)
      .map((line) => stripLineComment(line))
      .join("\n"),
  );
  return /datasource\s+[A-Za-z_]\w*\s*\{[^}]*\bprovider\s*=\s*"postgresql"/u.test(
    withoutComments,
  );
}

function stripBlockComments(text: string): string {
  return text.replaceAll(/\/\*[\s\S]*?\*\//gu, "");
}

function stripLineComment(line: string): string {
  let inString = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"' && line[i - 1] !== "\\") {
      inString = !inString;
    } else if (!inString && ch === "/" && line[i + 1] === "/") {
      return line.slice(0, i);
    }
  }
  return line;
}

/** Extracts the inner text of balanced parentheses starting at `openParenIndex`. */
function extractBalancedParens(
  text: string,
  openParenIndex: number,
): string | null {
  if (text[openParenIndex] !== "(") return null;
  let depth = 0;
  let inString = false;
  for (let i = openParenIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '"' && text[i - 1] !== "\\") {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return text.slice(openParenIndex + 1, i);
    }
  }
  return null;
}

/** Parses `[col1(sort: Desc), col2]` into `["col1", "col2"]`. */
function parseColumnList(raw: string): string[] {
  const cols: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of raw) {
    if (ch === "(") {
      depth += 1;
      current += ch;
    } else if (ch === ")") {
      depth -= 1;
      current += ch;
    } else if (ch === "," && depth === 0) {
      const col = current.trim().replace(/\(.*$/u, "").trim();
      if (col !== "") cols.push(col);
      current = "";
    } else {
      current += ch;
    }
  }
  const last = current.trim().replace(/\(.*$/u, "").trim();
  if (last !== "") cols.push(last);
  return cols;
}

/** Extracts the column list from `@@index(...)`, `@@unique(...)`, or `@@id(...)`. */
function parseModelIndexColumns(line: string): string[] | null {
  const attrMatch = /^@@(?:index|unique|id)\s*\(/u.exec(line);
  if (attrMatch === null) return null;
  const openIdx = attrMatch[0].length - 1;
  const inside = extractBalancedParens(line, openIdx);
  if (inside === null) return null;
  const bracketMatch = /\[([^\]]+)\]/u.exec(inside);
  if (bracketMatch === null) return null;
  const rawList = bracketMatch[1];
  if (rawList === undefined) return null;
  const cols = parseColumnList(rawList);
  return cols.length > 0 ? cols : null;
}

/** Extracts `fields: [...]` from `@relation(...)` on a field line, if present. */
function parseRelationFkColumns(line: string): string[] | null {
  const relMatch = /@relation\s*\(/u.exec(line);
  if (relMatch === null) return null;
  const openIdx = relMatch.index + relMatch[0].length - 1;
  const inside = extractBalancedParens(line, openIdx);
  if (inside === null) return null;
  const fieldsMatch = /\bfields\s*:\s*\[([^\]]+)\]/u.exec(inside);
  if (fieldsMatch === null) return null;
  const rawList = fieldsMatch[1];
  if (rawList === undefined) return null;
  const cols = parseColumnList(rawList);
  return cols.length > 0 ? cols : null;
}

function isFkCovered(
  fkCols: readonly string[],
  fieldUniqueOrId: ReadonlySet<string>,
  indexPrefixes: readonly (readonly string[])[],
): boolean {
  if (fkCols.length === 1) {
    const only = fkCols[0];
    if (only !== undefined && fieldUniqueOrId.has(only)) return true;
  }
  return indexPrefixes.some((idx) => {
    if (idx.length < fkCols.length) return false;
    const leading = new Set(idx.slice(0, fkCols.length));
    return fkCols.every((col) => leading.has(col));
  });
}

type ModelAccumulator = {
  readonly name: string;
  braceDepth: number;
  readonly fieldUniqueOrId: Set<string>;
  readonly indexPrefixes: string[][];
  readonly foreignKeys: ForeignKeySpec[];
};

function countBraceDelta(line: string): number {
  let delta = 0;
  for (const ch of line) {
    if (ch === "{") delta += 1;
    else if (ch === "}") delta -= 1;
  }
  return delta;
}

function collectModelLine(model: ModelAccumulator, line: string): void {
  const modelIndexCols = parseModelIndexColumns(line);
  if (modelIndexCols !== null) {
    model.indexPrefixes.push(modelIndexCols);
    return;
  }

  const fieldMatch = /^([A-Za-z_]\w*)\s+\S+/u.exec(line);
  if (fieldMatch?.[1] === undefined) return;
  const fieldName = fieldMatch[1];

  if (/@(?:id|unique)\b/u.test(line)) {
    model.fieldUniqueOrId.add(fieldName);
  }

  const fkCols = parseRelationFkColumns(line);
  if (fkCols !== null) {
    model.foreignKeys.push({ field: fieldName, cols: fkCols });
  }
}

function collectUnindexedForModel(
  normalizedPath: string,
  model: ModelAccumulator,
): string[] {
  const out: string[] = [];
  for (const fk of model.foreignKeys) {
    if (!isFkCovered(fk.cols, model.fieldUniqueOrId, model.indexPrefixes)) {
      out.push(
        `${normalizedPath}::${model.name}.${fk.field}(${fk.cols.join(",")})`,
      );
    }
  }
  return out;
}

/**
 * Finds every unindexed foreign key in a single Prisma schema.
 * Entry format: `<schemaPath>::<Model>.<relationField>(<col1>,<col2>)`.
 */
export function findUnindexedForeignKeys(
  schemaPath: string,
  schemaText: string,
): string[] {
  const normalizedPath = schemaPath.replaceAll("\\", "/");
  const lines = stripBlockComments(schemaText).split(/\r?\n/u);
  const unindexed: string[] = [];

  let currentModel: ModelAccumulator | null = null;

  for (const rawLine of lines) {
    const line = stripLineComment(rawLine).trim();
    if (line === "") continue;

    if (currentModel === null) {
      const modelMatch = /^model\s+([A-Za-z_]\w*)\s*\{/u.exec(line);
      if (modelMatch?.[1] !== undefined) {
        currentModel = {
          name: modelMatch[1],
          braceDepth: 1,
          fieldUniqueOrId: new Set<string>(),
          indexPrefixes: [],
          foreignKeys: [],
        };
      }
      continue;
    }

    currentModel.braceDepth += countBraceDelta(line);
    if (currentModel.braceDepth <= 0) {
      unindexed.push(...collectUnindexedForModel(normalizedPath, currentModel));
      currentModel = null;
      continue;
    }

    collectModelLine(currentModel, line);
  }

  if (currentModel !== null) {
    unindexed.push(...collectUnindexedForModel(normalizedPath, currentModel));
  }
  return unindexed.toSorted();
}

export function parseFkIndexBaseline(text: string): string[] {
  const parsed = FkIndexBaselineSchema.parse(JSON.parse(text));
  return [...new Set(parsed.entries)].toSorted();
}

export function formatFkIndexBaseline(entries: readonly string[]): string {
  const sorted = [...new Set(entries)].toSorted();
  return `${JSON.stringify({ entries: sorted }, null, 2)}\n`;
}

export function evaluateFkIndexRatchet(
  actual: readonly string[],
  baseline: readonly string[],
): FkIndexRatchetResult {
  const actualSet = new Set(actual);
  const baselineSet = new Set(baseline);
  const unindexedNew = [...actualSet]
    .filter((entry) => !baselineSet.has(entry))
    .toSorted();
  const staleBaseline = [...baselineSet]
    .filter((entry) => !actualSet.has(entry))
    .toSorted();
  return { unindexedNew, staleBaseline };
}
