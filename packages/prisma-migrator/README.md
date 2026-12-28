# `@shepherdjerred/prisma-migrator`

Lightweight PostgreSQL migration runner compatible with Prisma's `_prisma_migrations` table, advisory lock (`72707369`), and SHA-256 checksums.

Designed for Bun AOT (`bun build --compile --aot`) services that ship without the Prisma CLI or `node_modules` in their runtime container.

## Usage

```ts
import { runPrismaMigrations } from "@shepherdjerred/prisma-migrator";

// Load migrations from a directory on disk:
const result = await runPrismaMigrations({
  connectionString: process.env.DATABASE_URL!,
  migrationsDir: "/usr/share/golink/prisma/migrations",
});

// Or pass embedded migrations directly:
const embeddedResult = await runPrismaMigrations({
  connectionString: process.env.DATABASE_URL!,
  migrations: [{ name: "20261120000000_init", sql: "..." }],
});
```

## Guarantees

- Acquires Prisma's Postgres advisory lock (`pg_advisory_lock(72707369)`) for the duration of the run.
- Creates `_prisma_migrations` with Prisma's exact schema if it does not exist.
- Fails loudly if any migration is recorded as failed without a rollback (`finished_at IS NULL AND rolled_back_at IS NULL`).
- Applies each pending migration inside a transaction and updates `_prisma_migrations` with Prisma-compatible SHA-256 checksums so `prisma migrate status` reports zero drift.
