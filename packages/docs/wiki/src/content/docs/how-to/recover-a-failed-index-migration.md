---
title: Recover a failed index migration
description: Repair a Prisma migration that was interrupted while building or dropping an index, so the next release can deploy.
---

Use this when a new pod stays `Pending` because its `prisma-migrate` container
fails with `P3009` or `P3018`, and the migration runs
`CREATE INDEX CONCURRENTLY` or `DROP INDEX CONCURRENTLY`. `KubePodNotReady`
fires after 15 minutes. With a rolling deployment, the previous release keeps
serving.

Prisma has marked the migration as failed, and refuses every later deploy until
you repair it. The right repair depends on what happened, so find that out first.
None of the repairs change stored rows.

The commands use Test Engine. For another app, change the namespace, database
and names.

## 1. Find the migration and the running pod

```bash
kubectl -n test-engine get pods
kubectl -n test-engine logs <pending-pod> -c prisma-migrate
```

The log names the failed migration. Its `migration.sql` names the index.

## 2. Find out what happened

Open a session:

```bash
kubectl -n test-engine exec -it test-engine-postgresql-0 -c postgres -- \
  su postgres -c 'psql -d test_engine_db'
```

If only the pod was killed, PostgreSQL carries on without it. Wait until this
returns no rows:

```sql
SELECT pid, query FROM pg_stat_activity
WHERE query ILIKE '%INDEX CONCURRENTLY%'
  AND state = 'active' AND pid <> pg_backend_pid();
```

Then read Prisma's records of the migration:

```sql
SELECT started_at, finished_at, rolled_back_at FROM _prisma_migrations
WHERE migration_name = '<migration>' ORDER BY started_at;
```

A row with neither `finished_at` nor `rolled_back_at` is the failed one. Use the
first line that fits:

| What you see                    | What happened                                         | Repair                                |
| ------------------------------- | ----------------------------------------------------- | ------------------------------------- |
| Another row has a `finished_at` | Two pods ran it at the same moment, and one succeeded | Step 4 only. **Don't drop the index** |
| The migration drops an index    | The drop was interrupted, or finished without Prisma  | Step 4 only                           |
| The migration builds an index   | The build failed, or finished without Prisma          | Steps 3 and 4                         |

In the first case, dropping the index would leave the table without one: Prisma
counts the migration as done and doesn't build it again.

## 3. Drop what the build left

Only for the last line of the table. In the same session:

```sql
DROP INDEX CONCURRENTLY IF EXISTS "<index>";
```

Drop it even if the build finished and the index is valid. The migration fails if
the index already exists, and the previous release can't mark it as applied,
because it doesn't have the migration's files (`P3017`).

## 4. Mark the failed record as rolled back

Use a pod that is `Running`. It can be the previous release.

```bash
kubectl -n test-engine exec <running-pod> -c test-engine -- \
  bunx --no-install prisma migrate resolve --rolled-back <migration>
```

The pending pod retries by itself. To retry sooner, delete that pod, but first
run the first query in step 2 again: its retry may already be building.

## 5. Verify

The new pod becomes `Ready`, and the table has the index that `migration.sql`
describes, with `t` in the first column:

```sql
SELECT indisvalid, pg_get_indexdef(indexrelid)
FROM pg_index WHERE indrelid = 'test_executions'::regclass;
```

If the index is missing, run the `CREATE INDEX CONCURRENTLY` statement from
`migration.sql` by hand.

## Restore Test Engine's older index

`test_executions_test_case_id_created_at_covering_idx` replaced a smaller index
on the same columns. The older releases' queries can use the new one, so a
rollback doesn't need the old index. If you do need it, build it without
blocking uploads:

```sql
CREATE INDEX CONCURRENTLY "test_executions_test_case_id_created_at_idx"
  ON "test_executions" ("test_case_id", "created_at");
```

Uploads slow down while both indexes exist, so drop the one you don't keep.
