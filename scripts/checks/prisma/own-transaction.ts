/**
 * Whether a migration runs inside one transaction of its own.
 *
 * It reads squawk's parse tree, so comments, strings and function bodies are
 * judged by the same PostgreSQL parser that lints the file. Each line is one
 * node, indented two spaces per level; text inside a token is escaped, so a
 * string or function body cannot imitate a statement.
 */

/** A statement directly in the file, such as `  CREATE_TABLE@12..80`. */
const STATEMENT = /^ {2}([A-Z_]+)@\d+\.\.\d+/u;
/** A direct part of a statement, such as `    BEGIN_KW@0..5 "BEGIN"`. */
const PART = /^ {4}([A-Z_]+)@\d+\.\.\d+/u;
const IGNORED = new Set(["COMMENT", "WHITESPACE"]);

/**
 * Statements that start, end or divide a transaction, and text squawk could
 * not parse. Between `BEGIN` and `COMMIT` none of them is allowed.
 */
const TRANSACTION_CONTROL = /^(?:BEGIN|ERROR)$|TRANSACTION|SAVEPOINT/u;

/**
 * True only for a bare `BEGIN;` first, a bare `COMMIT;` last, and no other
 * transaction control between them. Anything else, including options such as
 * `COMMIT AND CHAIN`, is not recognized and is linted as before.
 */
export function hasOwnTransaction(parseTree: string): boolean {
  const statements: { kind: string; parts: string[] }[] = [];
  for (const line of parseTree.split("\n")) {
    const kind = STATEMENT.exec(line)?.[1];
    const part = PART.exec(line)?.[1];
    if (kind !== undefined && !IGNORED.has(kind))
      statements.push({ kind, parts: [] });
    else if (part !== undefined && !IGNORED.has(part))
      statements.at(-1)?.parts.push(part);
  }
  const first = statements.at(0);
  const last = statements.at(-1);
  const between = statements.slice(1, -1);
  return (
    first?.kind === "BEGIN" &&
    first.parts.join(" ") === "BEGIN_KW SEMICOLON" &&
    last?.kind === "COMMIT_TRANSACTION" &&
    last.parts.join(" ") === "COMMIT_KW SEMICOLON" &&
    !between.some(({ kind }) => TRANSACTION_CONTROL.test(kind))
  );
}
