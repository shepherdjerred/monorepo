export type SqlGuardResult =
  | { readonly ok: true; readonly sanitizedSql: string }
  | { readonly ok: false; readonly error: string };

const FORBIDDEN_KEYWORD_SET = new Set([
  "INSERT",
  "UPDATE",
  "DELETE",
  "MERGE",
  "UPSERT",
  "DROP",
  "ALTER",
  "TRUNCATE",
  "CREATE",
  "GRANT",
  "REVOKE",
  "COPY",
  "CALL",
  "DO",
  "EXECUTE",
  "PREPARE",
  "DEALLOCATE",
  "LOCK",
  "VACUUM",
  "ANALYZE",
  "CLUSTER",
  "REINDEX",
  "SET",
  "RESET",
  "LISTEN",
  "NOTIFY",
  "UNLISTEN",
  "LOAD",
  "SECURITY",
  "IMPORT",
  "PG_READ_FILE",
  "PG_READ_BINARY_FILE",
  "PG_LS_DIR",
  "PG_STAT_FILE",
  "LO_IMPORT",
  "LO_EXPORT",
  "DBLINK",
  "DBLINK_EXEC",
  "COMMIT",
  "ROLLBACK",
  "ABORT",
  "BEGIN",
  "START",
  "SAVEPOINT",
  "RELEASE",
  "DISCARD",
  "SET_CONFIG",
  "PG_TERMINATE_BACKEND",
  "PG_CANCEL_BACKEND",
  "PG_RELOAD_CONF",
  "PG_ROTATE_LOGFILE",
]);

const IDENT_CHAR_PATTERN = /[\w$]/u;
const DOLLAR_QUOTE_OR_PARAM_PATTERN = /^\$(?:[^\s$;(),.'"+*/-]*\$|\d+)/u;

function isEscapeStringPrefix(sql: string, quoteIdx: number): boolean {
  if (quoteIdx === 0) return false;
  const prefix = sql[quoteIdx - 1];
  if (prefix !== "E" && prefix !== "e") return false;
  if (quoteIdx === 1) return true;
  return !IDENT_CHAR_PATTERN.test(sql[quoteIdx - 2] ?? "");
}

function scanSingleQuoted(
  sql: string,
  startIdx: number,
  allowBackslashEscape: boolean,
): {
  readonly nextIdx: number;
  readonly literal: string;
  readonly closed: boolean;
} {
  let i = startIdx + 1;
  let literal = "'";
  while (i < sql.length) {
    const ch = sql[i] ?? "";
    if (allowBackslashEscape && ch === "\\") {
      const escaped = sql[i + 1];
      if (escaped === undefined) {
        return { nextIdx: sql.length, literal: `${literal}\\`, closed: false };
      }
      literal += `\\${escaped}`;
      i += 2;
      continue;
    }
    literal += ch;
    if (ch === "'") {
      if (sql[i + 1] === "'") {
        literal += "'";
        i += 2;
        continue;
      }
      return { nextIdx: i + 1, literal, closed: true };
    }
    i += 1;
  }
  return { nextIdx: i, literal, closed: false };
}

function scanDoubleQuoted(
  sql: string,
  startIdx: number,
): {
  readonly nextIdx: number;
  readonly literal: string;
  readonly closed: boolean;
} {
  let i = startIdx + 1;
  let literal = '"';
  while (i < sql.length) {
    const ch = sql[i] ?? "";
    literal += ch;
    if (ch === '"') {
      if (sql[i + 1] === '"') {
        literal += '"';
        i += 2;
        continue;
      }
      return { nextIdx: i + 1, literal, closed: true };
    }
    i += 1;
  }
  return { nextIdx: i, literal, closed: false };
}

function scanBlockComment(
  sql: string,
  startIdx: number,
): { readonly nextIdx: number; readonly closed: boolean } {
  let depth = 1;
  let i = startIdx + 2;
  while (i < sql.length && depth > 0) {
    const pair = sql.slice(i, i + 2);
    if (pair === "/*") {
      depth += 1;
      i += 2;
    } else if (pair === "*/") {
      depth -= 1;
      i += 2;
    } else {
      i += 1;
    }
  }
  return { nextIdx: i, closed: depth === 0 };
}

function scanLineComment(sql: string, startIdx: number): number {
  const nl = sql.indexOf("\n", startIdx + 2);
  return nl === -1 ? sql.length : nl;
}

type TokenScanResult =
  | {
      readonly ok: true;
      readonly nextIdx: number;
      readonly stripped: string;
      readonly masked: string;
    }
  | { readonly ok: false };

function scanNextToken(sql: string, i: number): TokenScanResult {
  const ch = sql[i] ?? "";
  if (ch === "'") {
    const lit = scanSingleQuoted(sql, i, isEscapeStringPrefix(sql, i));
    return lit.closed
      ? { ok: true, nextIdx: lit.nextIdx, stripped: lit.literal, masked: "''" }
      : { ok: false };
  }
  if (ch === '"') {
    const ident = scanDoubleQuoted(sql, i);
    return ident.closed
      ? {
          ok: true,
          nextIdx: ident.nextIdx,
          stripped: ident.literal,
          masked: ident.literal.replaceAll(";", " "),
        }
      : { ok: false };
  }
  if (ch === "$" && DOLLAR_QUOTE_OR_PARAM_PATTERN.test(sql.slice(i))) {
    return { ok: false };
  }
  const pair = sql.slice(i, i + 2);
  if (pair === "--") {
    return {
      ok: true,
      nextIdx: scanLineComment(sql, i),
      stripped: " ",
      masked: " ",
    };
  }
  if (pair === "/*") {
    const comment = scanBlockComment(sql, i);
    return comment.closed
      ? { ok: true, nextIdx: comment.nextIdx, stripped: " ", masked: " " }
      : { ok: false };
  }
  return { ok: true, nextIdx: i + 1, stripped: ch, masked: ch };
}

function stripCommentsAndMaskLiterals(sql: string): {
  readonly stripped: string;
  readonly masked: string;
  readonly unterminated: boolean;
} {
  let stripped = "";
  let masked = "";
  let i = 0;

  while (i < sql.length) {
    const step = scanNextToken(sql, i);
    if (!step.ok) return { stripped, masked, unterminated: true };
    stripped += step.stripped;
    masked += step.masked;
    i = step.nextIdx;
  }

  return { stripped, masked, unterminated: false };
}

/**
 * Validates that a user-submitted query is a single read-only SELECT or WITH
 * query with no mutating keywords or multi-statement semicolons.
 * Enforced alongside PostgreSQL's `READ ONLY` transaction + `analytics_ro` role.
 */
export function validateReadOnlySql(rawQuery: string): SqlGuardResult {
  const trimmed = rawQuery.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "Query must not be empty." };
  }

  const { stripped, masked, unterminated } =
    stripCommentsAndMaskLiterals(trimmed);
  if (unterminated) {
    return {
      ok: false,
      error:
        "Unterminated string, comment, or disallowed dollar-quoting or parameter.",
    };
  }

  const cleanedMasked = masked.trim().replace(/;+\s*$/u, "");
  const cleanedStripped = stripped.trim().replace(/;+\s*$/u, "");

  if (cleanedMasked.length === 0) {
    return { ok: false, error: "Query must contain a SELECT statement." };
  }

  if (cleanedMasked.includes(";")) {
    return {
      ok: false,
      error: "Multiple SQL statements are not allowed.",
    };
  }

  const tokens = cleanedMasked
    .split(/\W+/u)
    .filter((token) => token.length > 0)
    .map((token) => token.toUpperCase());

  const first = tokens[0];
  if (first !== "SELECT" && first !== "WITH") {
    return {
      ok: false,
      error: "Only read-only SELECT or WITH queries are permitted.",
    };
  }

  for (const token of tokens) {
    if (FORBIDDEN_KEYWORD_SET.has(token)) {
      return {
        ok: false,
        error: `Disallowed SQL keyword: ${token}`,
      };
    }
  }

  return { ok: true, sanitizedSql: cleanedStripped };
}
