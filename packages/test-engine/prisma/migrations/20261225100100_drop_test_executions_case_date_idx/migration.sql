-- The covering index built by the previous migration replaces this one. Prisma
-- only gets here after that build succeeded. Keep this one statement:
-- CONCURRENTLY fails inside the transaction Prisma opens around several.
DROP INDEX CONCURRENTLY IF EXISTS "test_executions_test_case_id_created_at_idx";
