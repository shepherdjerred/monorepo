import type { Database, SQLQueryBindings, Statement } from "bun:sqlite";

export type FinalizableStatement = {
  readonly finalize: () => void;
};

/**
 * Prepare a SQLite statement, run `work`, and always finalize in `finally` so
 * Windows releases OS file handles immediately when the database closes.
 */
export function withPreparedStatement<T>(
  database: Database,
  sql: string,
  work: (statement: Statement) => T,
): T {
  const statement = database.prepare(sql);
  try {
    return work(statement);
  } finally {
    statement.finalize();
  }
}

/**
 * Prepare a record of statements, run `work`, and finalize every statement in
 * `finally`.
 */
export function withPreparedStatements<
  TMap extends Record<string, FinalizableStatement>,
  TResult,
>(prepare: () => TMap, work: (statements: TMap) => TResult): TResult {
  const statements = prepare();
  try {
    return work(statements);
  } finally {
    for (const statement of Object.values(statements)) {
      statement.finalize();
    }
  }
}

export function prepareAll(
  database: Database,
  sql: string,
  ...values: SQLQueryBindings[]
): unknown[] {
  return withPreparedStatement(database, sql, (statement) =>
    statement.all(...values),
  );
}

export function prepareGet(
  database: Database,
  sql: string,
  ...values: SQLQueryBindings[]
): unknown {
  return withPreparedStatement(database, sql, (statement) =>
    statement.get(...values),
  );
}

export function prepareRun(
  database: Database,
  sql: string,
  ...values: SQLQueryBindings[]
): ReturnType<Statement["run"]> {
  return withPreparedStatement(database, sql, (statement) =>
    statement.run(...values),
  );
}
