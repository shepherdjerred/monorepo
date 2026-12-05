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
]);

function scanSingleQuoted(
  sql: string,
  startIdx: number,
): {
  readonly nextIdx: number;
  readonly literal: string;
  readonly closed: boolean;
} {
  let i = startIdx + 1;
  let literal = "'";
  while (i < sql.length) {
    const ch = sql[i] ?? "";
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

function stripCommentsAndMaskLiterals(sql: string): {
  readonly stripped: string;
  readonly masked: string;
  readonly unterminated: boolean;
} {
  let stripped = "";
  let masked = "";
  let i = 0;

  while (i < sql.length) {
    const ch = sql[i] ?? "";
    const pair = sql.slice(i, i + 2);

    if (ch === "'") {
      const lit = scanSingleQuoted(sql, i);
      stripped += lit.literal;
      masked += "''";
      if (!lit.closed) return { stripped, masked, unterminated: true };
      i = lit.nextIdx;
    } else if (ch === "$" && /^\$\w*\$/u.test(sql.slice(i))) {
      return { stripped, masked, unterminated: true };
    } else if (pair === "--") {
      i = scanLineComment(sql, i);
      stripped += " ";
      masked += " ";
    } else if (pair === "/*") {
      const comment = scanBlockComment(sql, i);
      if (!comment.closed) return { stripped, masked, unterminated: true };
      i = comment.nextIdx;
      stripped += " ";
      masked += " ";
    } else {
      stripped += ch;
      masked += ch;
      i += 1;
    }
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
      error: "Unterminated string, comment, or disallowed dollar-quoting.",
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
