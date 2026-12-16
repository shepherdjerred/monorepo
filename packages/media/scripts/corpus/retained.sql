-- Private pipeline only. Pipe psql -X -qAt output directly to retained.ts.
-- Sample the most recently observed movie listings. The selection instant
-- is the last recorded observation per movie, with the current guide applied.
BEGIN READ ONLY;
SET LOCAL TIME ZONE 'UTC';
WITH observations AS (
  SELECT m.id AS target, r.id, r.title, r."providerId", r.attributes->'sizeBytes' AS bytes,
    r."sourceEvidence"->'editionEvidence' AS evidence, r.availability->'seeders' AS seeders,
    r."createdAt" AT TIME ZONE 'UTC' AS first_seen,
    (r.availability->>'observedAt')::timestamptz AS observed,
    p.configuration->'selection' AS policy, p.enabled
  FROM "ReleaseCandidate" r
  JOIN "MediaItem" m ON m.id = ANY(r."searchedForMediaIds") AND m.kind = 'movie'
  JOIN "MediaProvider" p ON p.id = r."providerId"
  WHERE r.availability->>'providerId' = r."providerId"
    AND r.availability->>'providerReleaseId' = r."providerReleaseId"
), ranked AS (
  SELECT *, row_number() OVER (PARTITION BY target ORDER BY observed DESC, id) AS n
  FROM observations
), sample AS (
  SELECT *, max(greatest(observed, first_seen)) OVER (PARTITION BY target) AS evaluated
  FROM ranked WHERE n <= 12
), cases AS (
  SELECT target, jsonb_agg(jsonb_build_object(
    'key', id, 'providerId', "providerId", 'title', title, 'sizeBytes', bytes,
    'editionEvidence', evidence, 'references', '[]'::jsonb, 'members', null,
    'observation', jsonb_build_object(
      'policy', policy, 'seeders', seeders, 'enabled', enabled,
      'firstSeenAt', to_char(first_seen, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'observedAt', to_char(observed, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'evaluatedAt', to_char(evaluated, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'rejected', EXISTS (
        SELECT 1 FROM "LibraryAsset" a JOIN "AssetCoverage" c ON a.id = c."assetId"
        WHERE c."mediaId" = sample.target AND c.edition = 'default'
          AND a.state = 'rejected' AND a.properties->>'releaseId' = sample.id
      ) OR EXISTS (
        SELECT 1 FROM "AcquisitionAttempt" t WHERE t."releaseId" = sample.id
          AND sample.target = ANY(t."mediaIds") AND t.edition = 'default'
          AND t.state IN ('failed', 'rejected')
      )
    )
  ) ORDER BY n) AS candidates
  FROM sample GROUP BY target ORDER BY max(observed) DESC, target LIMIT 5
), inputs AS (
  SELECT jsonb_build_object(
    'schemaVersion', 1, 'requestedKey', m.id, 'current', null, 'candidates', c.candidates,
    'catalog', jsonb_build_array(jsonb_build_object(
      'key', m.id, 'kind', m.kind, 'title', m.title, 'year', m.year,
      'tmdbId', m."tmdbId", 'parentKey', null, 'seasonNumber', null, 'episodeNumber', null,
      'absoluteNumber', null, 'runtimeMinutes', m."runtimeMinutes", 'originalLanguage', m."originalLanguage",
      'aliases', jsonb_path_query_array(m."externalIds", '$.catalogIdentity.aliases[*].title'),
      'externalIds', jsonb_strip_nulls(jsonb_build_object(
        'tmdb', m."tmdbId"::text, 'imdb', m."externalIds"->>'imdb'))
    ))
  ) AS input
  FROM cases c JOIN "MediaItem" m ON m.id = c.target
)
SELECT jsonb_build_object('profile', jsonb_build_object(
  'id', q.id, 'version', q.version, 'rules', q.rules),
  'inputs', (SELECT jsonb_agg(input) FROM inputs))
FROM "QualityProfileDefault" d JOIN "QualityProfile" q ON d."profileId" = q.id
WHERE d.kind = 'movie';
COMMIT;
