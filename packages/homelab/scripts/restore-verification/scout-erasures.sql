-- Run read-only on the current Scout database for the same stage.
SET default_transaction_read_only = on;
SELECT json_build_object(
    'namespace', current_setting('scout.namespace'),
    'capturedAt', to_char(
        current_timestamp AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
    ),
    'hashes', coalesce(json_agg("puuidHash" ORDER BY "puuidHash"), '[]'::json)
) FROM "ErasedPuuid";
