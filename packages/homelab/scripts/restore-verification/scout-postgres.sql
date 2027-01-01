-- Run against the restored Scout PostgreSQL database, before starting the job.
-- All subqueries share the same statement snapshot.
SET default_transaction_read_only = on;
SELECT json_build_object(
    'database', current_database(),
    'accounts', (SELECT count(*) FROM "Account"),
    'segments', (
        SELECT coalesce(json_agg(json_build_object(
            'day', dt, 'key', "objectKey", 'sha256', sha256
        ) ORDER BY dt, sha256), '[]'::json) FROM "CrawlSegment"
    ),
    'erased', (
        SELECT coalesce(json_agg("puuidHash" ORDER BY "puuidHash"), '[]'::json)
        FROM "ErasedPuuid"
    )
);
