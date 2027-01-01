-- Keep the emptiness check and both drops in one atomic statement.
DO $$
BEGIN
    SET LOCAL lock_timeout = '2s';
    LOCK TABLE "MediaIssue", "MediaIssueEvent" IN ACCESS EXCLUSIVE MODE;

    IF EXISTS (SELECT 1 FROM "MediaIssue")
        OR EXISTS (SELECT 1 FROM "MediaIssueEvent")
    THEN
        RAISE EXCEPTION 'Media legacy issue history must be reconciled before retirement';
    END IF;

    DROP TABLE "MediaIssueEvent";
    DROP TABLE "MediaIssue";
END;
$$;
