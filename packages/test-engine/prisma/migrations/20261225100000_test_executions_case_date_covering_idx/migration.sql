-- Lets the console read a test's durations from the index alone. Keep this one
-- statement: Prisma wraps several in a transaction, where CONCURRENTLY fails.
-- Don't add IF NOT EXISTS: it would accept an invalid index left by a failed
-- build. To repair one, see the wiki how-to "Recover a failed index migration".
CREATE INDEX CONCURRENTLY "test_executions_test_case_id_created_at_covering_idx" ON "test_executions"("test_case_id", "created_at") INCLUDE ("duration_ms", "status");
