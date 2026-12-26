const MAX_ERRORS = 32;
const PRISMA_CODE = /^P\d{4}$/u;
const SQLITE_CODE = /^SQLITE_[A-Z0-9_]{1,64}$/u;
const SQL_STATE = /^[0-9A-Z]{5}$/u;
const ERROR_CODE = /^[A-Za-z][\w.-]{1,79}$/u;

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null
    ? Reflect.get(value, key)
    : undefined;
}

/** Prisma's driver adapters nest PostgreSQL's own error under `meta`. */
function postgresError(error: Error): unknown {
  const meta = field(error, "meta");
  const adapterCause = field(field(meta, "driverAdapterError"), "cause");
  return adapterCause ?? meta;
}

function sqlState(error: Error): string | undefined {
  const nested = postgresError(error);
  const candidates = [
    field(nested, "originalCode"),
    // Raw query failures (P2010) carry the code directly.
    field(nested, "code"),
    // node-postgres errors have a severity beside the code.
    field(error, "severity") === undefined ? undefined : field(error, "code"),
    // Bun's SQL client puts it in errno, as a string.
    field(error, "errno"),
  ];
  for (const code of candidates)
    if (
      typeof code === "string" &&
      SQL_STATE.test(code) &&
      !PRISMA_CODE.test(code)
    )
      return code;
  return undefined;
}

function httpStatus(error: Error): string | undefined {
  const status = field(error, "status") ?? field(error, "statusCode");
  return typeof status === "number" &&
    Number.isInteger(status) &&
    status >= 400 &&
    status <= 599
    ? String(status)
    : undefined;
}

function integer(value: unknown): string | undefined {
  return typeof value === "number" && Number.isInteger(value)
    ? String(value)
    : undefined;
}

/** An error's causes and an AggregateError's members, nearest first. */
function errorTree(error: unknown): Error[] {
  const found: Error[] = [];
  const queue: unknown[] = [error];
  while (queue.length > 0 && found.length < MAX_ERRORS) {
    const next = queue.shift();
    if (!(next instanceof Error) || found.includes(next)) continue;
    found.push(next);
    if (next instanceof AggregateError) {
      const members: readonly unknown[] = next.errors;
      queue.push(...members);
    }
    queue.push(next.cause);
  }
  return found;
}

function codeTags(error: Error): Record<string, string | undefined> {
  const code = field(error, "code");
  const postgresCode = sqlState(error);
  const tags = {
    postgresCode,
    httpStatus: httpStatus(error),
    exitCode: integer(field(error, "exitCode")),
  };
  if (typeof code !== "string" || code === postgresCode) return tags;
  if (PRISMA_CODE.test(code)) return { ...tags, prismaCode: code };
  if (SQLITE_CODE.test(code))
    return {
      ...tags,
      sqliteCode: code,
      sqliteErrno: integer(field(error, "errno")),
    };
  return ERROR_CODE.test(code) ? { ...tags, errorCode: code } : tags;
}

/**
 * Codes from the whole cause chain, as searchable tags. The outermost value of
 * each wins, because it is the closest to what the caller saw.
 */
export function errorDiagnostics(error: unknown): Record<string, string> {
  const tags: Record<string, string> = {};
  for (const cause of errorTree(error))
    for (const [key, value] of Object.entries(codeTags(cause)))
      if (value !== undefined) tags[key] ??= value;
  return tags;
}
