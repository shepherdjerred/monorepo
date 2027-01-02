import path from "node:path";
import { envWithPostgresBin, runCommandAsync } from "./binaries.ts";
import { createTemplateTestDatabase } from "./databases.ts";
import { ensureSharedPostgres } from "./server.ts";
import type { TestDatabasePrefix } from "./sweep.ts";

/**
 * Store contract harness.
 *
 * A store with an in-memory twin and a PostgreSQL implementation keeps one
 * `describe<Store>Contract(label, make)` in a `<store>.contract.ts` file. Two
 * runners call it: `<store>.memory.contract.test.ts` with
 * {@link memoryStoreHarness} in the `ci` tier, and
 * `<store>.postgres.contract.integration.test.ts` with
 * {@link postgresStoreHarness} in the `extended` tier. Every `make()` returns a
 * fresh {@link StoreHarness}; the contract closes it after each case.
 */
export type StoreHarness<S> = {
  readonly store: S;
  readonly clock: ManualClock;
  readonly close: () => Promise<void>;
};

export type StoreContractCase<S> = {
  readonly title: string;
  readonly run: (harness: StoreHarness<S>) => Promise<void>;
};

/** Run one contract case against a fresh harness and always close it. */
export async function runStoreContractCase<S>(
  make: () => Promise<StoreHarness<S>>,
  run: (harness: StoreHarness<S>) => Promise<void>,
): Promise<void> {
  const harness = await make();
  try {
    await run(harness);
  } finally {
    await harness.close();
  }
}

/** A store opened on one database, and how to release it before the drop. */
export type StoreConnection<S> = {
  readonly store: S;
  readonly close: () => Promise<void>;
};

/** Where a {@link ManualClock} starts unless told otherwise: millisecond-precise and UTC. */
export const MANUAL_CLOCK_START = "2026-11-27T08:00:00.123Z";

/**
 * A clock that only moves when the test moves it. Contracts read time from it
 * so both implementations see the same instants, including milliseconds.
 */
export class ManualClock {
  #ms: number;

  constructor(start: Date | string = MANUAL_CLOCK_START) {
    this.#ms = instant(start);
  }

  now(): Date {
    return new Date(this.#ms);
  }

  nowMs(): number {
    return this.#ms;
  }

  /** The current instant as an ISO 8601 UTC string with milliseconds. */
  iso(): string {
    return this.now().toISOString();
  }

  advance(ms: number): Date {
    if (!Number.isFinite(ms) || ms < 0) {
      throw new RangeError(
        `ManualClock.advance needs a finite, non-negative duration, got ${String(ms)}`,
      );
    }
    this.#ms += ms;
    return this.now();
  }

  set(at: Date | string): Date {
    this.#ms = instant(at);
    return this.now();
  }
}

function instant(at: Date | string): number {
  const ms = typeof at === "string" ? Date.parse(at) : at.getTime();
  if (Number.isNaN(ms)) {
    throw new RangeError(
      `ManualClock needs a valid instant, got ${String(at)}`,
    );
  }
  return ms;
}

/** `make` for the `ci`-tier runner: a fresh in-memory store per case. */
export function memoryStoreHarness<S>(
  build: (clock: ManualClock) => S,
  options: { readonly start?: Date | string } = {},
): () => Promise<StoreHarness<S>> {
  return () => {
    const clock = new ManualClock(options.start);
    return Promise.resolve({
      store: build(clock),
      clock,
      close: () => Promise.resolve(),
    });
  };
}

export type PostgresStoreHarnessOptions<S> = {
  /** The package directory whose `migrate:deploy` script builds the schema. */
  readonly packageRoot: string;
  readonly prefix: TestDatabasePrefix;
  /** Defaults to `<packageRoot>/prisma/migrations`; its files key the template. */
  readonly migrationsDir?: string;
  /** Environment variable name read by `migrate:deploy` (defaults to `DATABASE_URL`). */
  readonly databaseUrlEnv?: string;
  readonly start?: Date | string;
  readonly build: (
    databaseUrl: string,
    clock: ManualClock,
  ) => StoreConnection<S> | Promise<StoreConnection<S>>;
};

/**
 * `make` for the `extended`-tier runner. Each call clones a database from a
 * template migrated once per migration hash on the shared test PostgreSQL,
 * opens the store on it, and drops it on `close`.
 */
export function postgresStoreHarness<S>(
  options: PostgresStoreHarnessOptions<S>,
): () => Promise<StoreHarness<S>> {
  const migrationsDir =
    options.migrationsDir ??
    path.join(options.packageRoot, "prisma", "migrations");
  const databaseUrlEnv = options.databaseUrlEnv ?? "DATABASE_URL";
  return async () => {
    const { superUrl } = ensureSharedPostgres();
    const database = await createTemplateTestDatabase({
      prefix: options.prefix,
      adminUrl: superUrl,
      migrationsDir,
      populate: (templateUrl) =>
        migrateDeploy(options.packageRoot, templateUrl, databaseUrlEnv),
    });
    const clock = new ManualClock(options.start);
    let connection: StoreConnection<S>;
    try {
      connection = await options.build(database.url, clock);
    } catch (error) {
      await database.drop();
      throw error;
    }
    return {
      store: connection.store,
      clock,
      close: async () => {
        try {
          await connection.close();
        } finally {
          await database.drop();
        }
      },
    };
  };
}

async function migrateDeploy(
  packageRoot: string,
  databaseUrl: string,
  databaseUrlEnv: string,
): Promise<void> {
  const migrate = await runCommandAsync(["bun", "run", "migrate:deploy"], {
    cwd: packageRoot,
    env: envWithPostgresBin({ [databaseUrlEnv]: databaseUrl }),
  });
  if (migrate.exitCode !== 0) {
    throw new Error(
      `migrate:deploy failed in ${packageRoot}: ${migrate.stderr || migrate.stdout}`,
    );
  }
}
