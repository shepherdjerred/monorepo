-- Feed psql -X -qAt -v ON_ERROR_STOP=1 output directly to scripts/corpus/history.ts.
-- Exclude titles, accounts, release locators, paths, provider payloads and raw volume IDs.
BEGIN READ ONLY;
WITH claims AS (
  SELECT item->>'captureId' AS capture, item->>'provenanceKey' AS provenance
  FROM "ApplicationEvent" e CROSS JOIN LATERAL jsonb_array_elements(e.payload->'claims') item
  WHERE e.kind = 'seerr_request_history_imported'
), reviewed AS (
  SELECT DISTINCT ON (q.provenance) q.provenance, r.payload
  FROM claims q
  JOIN "MigrationRecord" r ON r."captureId" = q.capture AND r."provenanceKey" = q.provenance
  JOIN "MigrationCapture" c ON c.id = r."captureId"
  WHERE r.kind = 'request' AND c."sourceKind" = 'seerr' AND c.complete AND c.stable
  ORDER BY q.provenance, c."completedAt" DESC, c.id DESC
), requests AS (
  SELECT payload->>'scope' AS scope, (payload->>'active')::boolean AS active,
    (payload#>>'{externalIds,tmdb}')::int AS tmdb, (payload#>>'{externalIds,tvdb}')::int AS tvdb,
    payload->'seasons' AS seasons, payload->>'requestedAt' AS "requestedAt"
  FROM reviewed
), captures AS (
  SELECT DISTINCT ON ("sourceKind", "sourceInstanceId")
    id, "sourceKind" AS source, "sourceInstanceId" AS instance
  FROM "MigrationCapture"
  WHERE "sourceKind" IN ('radarr', 'sonarr') AND complete AND stable
  ORDER BY "sourceKind", "sourceInstanceId", "completedAt" DESC, id DESC
), catalog AS (
  SELECT c.source, c.instance, r."sourceId" AS id, r.payload
  FROM captures c JOIN "MigrationRecord" r ON c.id = r."captureId"
  WHERE r.kind = 'media'
), roots AS (
  SELECT source, instance, id,
    (payload#>>'{externalIds,tmdb}')::int AS tmdb, (payload#>>'{externalIds,tvdb}')::int AS tvdb
  FROM catalog WHERE payload->>'mediaKind' IN ('movie','series')
), episodes AS (
  SELECT instance, id, payload->>'parentSourceId' AS parent,
    (payload->>'season')::int AS season, (payload->>'episode')::int AS number
  FROM catalog WHERE source = 'sonarr' AND payload->>'mediaKind' = 'episode'
), activity AS (
  SELECT payload->>'source' AS source, payload
  FROM "ApplicationEvent"
  WHERE kind = 'legacy_activity' AND payload->>'source' IN ('radarr','sonarr')
    AND payload->>'action' IN ('grabbed','downloadFailed','downloadFolderImported')
), events AS (
  SELECT source,
    encode(sha256(convert_to('kubernetes-pvc:media/' || source || '-pvc:' ||
      (payload->>'sourceInstanceId'), 'UTF8')), 'hex') AS instance,
    CASE WHEN source = 'radarr' THEN payload->>'movieId' ELSE 'series:' || (payload->>'seriesId') END AS root,
    'episode:' || (payload->>'episodeId') AS episode,
    payload->>'sourceDate' AS at, (payload->>'originalId')::int AS sequence,
    payload->>'action' AS action, (payload->>'qualityId')::int AS quality
  FROM activity
), targets AS (
  SELECT DISTINCT unnest("searchedForMediaIds") AS id FROM "ReleaseCandidate"
), searches AS (
  SELECT CASE WHEN m.kind = 'movie' THEN 'movie' ELSE 'season' END AS scope,
    CASE WHEN m.kind = 'movie' THEN m."tmdbId"
      WHEN p.kind = 'series' THEN p."tmdbId" ELSE s."tmdbId" END AS tmdb,
    m."seasonNumber" AS season
  FROM targets t JOIN "MediaItem" m ON t.id = m.id
  LEFT JOIN "MediaItem" p ON p.id = m."parentId"
  LEFT JOIN "MediaItem" s ON s.id = p."parentId"
  WHERE m.kind IN ('movie', 'episode')
)
SELECT jsonb_build_object(
  'schemaVersion', 1,
  'reviewed', (SELECT count(DISTINCT provenance) FROM claims),
  'requests', (SELECT coalesce(jsonb_agg(requests), '[]') FROM requests),
  'roots', (SELECT coalesce(jsonb_agg(roots), '[]') FROM roots),
  'episodes', (SELECT coalesce(jsonb_agg(episodes), '[]') FROM episodes),
  'events', (SELECT coalesce(jsonb_agg(events), '[]') FROM events),
  'searches', (SELECT coalesce(jsonb_agg(searches), '[]') FROM searches)
);
COMMIT;
