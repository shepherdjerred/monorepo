-- Wave 2D: Drop MediaHandoff*, MediaStorageAuthority, and LegacyWriterLease
-- subsystems, simplify MediaRuntimeState to active|paused + reason, and
-- simplify MediaCapacityObservation to direct disk capacity metrics.

-- 1. Simplify MediaRuntimeState losslessly (map legacy "observe" -> "paused").
ALTER TABLE "MediaRuntimeState"
  ADD COLUMN "reason" TEXT,
  ALTER COLUMN "mode" SET DEFAULT 'paused';

UPDATE "MediaRuntimeState"
  SET "mode" = 'paused'
  WHERE "mode" = 'observe';

ALTER TABLE "MediaRuntimeState"
  DROP COLUMN "ownershipConfirmed";

-- 2. Simplify MediaCapacityObservation losslessly (preserve existing samples).
ALTER TABLE "MediaCapacityObservation"
  DROP CONSTRAINT IF EXISTS "MediaCapacityObservation_order",
  DROP CONSTRAINT IF EXISTS "MediaCapacityObservation_mount_result",
  DROP CONSTRAINT IF EXISTS "MediaCapacityObservation_sample_result",
  ADD COLUMN "outcome" TEXT NOT NULL DEFAULT 'unavailable',
  ADD COLUMN "reason" TEXT,
  ADD COLUMN "observedAt" TIMESTAMP(3),
  ADD COLUMN "completedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

UPDATE "MediaCapacityObservation"
  SET
    "outcome" = COALESCE("sampleOutcome", 'unavailable'),
    "reason" = CASE
      WHEN "sampleOutcome" = 'observed' THEN NULL
      ELSE COALESCE("sampleReason", "mountReason", 'sample_missing')
    END,
    "observedAt" = "sampleObservedAt",
    "completedAt" = COALESCE("sampleCompletedAt", "mountCompletedAt", "cycleStartedAt", CURRENT_TIMESTAMP),
    "totalBytes" = CASE WHEN "sampleOutcome" = 'observed' THEN "totalBytes" ELSE NULL END,
    "availableBytes" = CASE WHEN "sampleOutcome" = 'observed' THEN "availableBytes" ELSE NULL END;

ALTER TABLE "MediaCapacityObservation"
  ALTER COLUMN "outcome" DROP DEFAULT,
  ALTER COLUMN "completedAt" DROP DEFAULT,
  DROP COLUMN "cycleRevision",
  DROP COLUMN "cycleEpoch",
  DROP COLUMN "cycleStartedAt",
  DROP COLUMN "mountResultRevision",
  DROP COLUMN "mountOutcome",
  DROP COLUMN "mountReason",
  DROP COLUMN "mountEpoch",
  DROP COLUMN "mountCompletedAt",
  DROP COLUMN "mountObservedAt",
  DROP COLUMN "mountExpiresAt",
  DROP COLUMN "mountBinding",
  DROP COLUMN "mountBindingDigest",
  DROP COLUMN "mountEvidence",
  DROP COLUMN "sampleAttempt",
  DROP COLUMN "sampleAttemptCycle",
  DROP COLUMN "sampleAttemptStartedAt",
  DROP COLUMN "sampleResultAttempt",
  DROP COLUMN "sampleOutcome",
  DROP COLUMN "sampleReason",
  DROP COLUMN "sampleEpoch",
  DROP COLUMN "sampleStartedAt",
  DROP COLUMN "sampleObservedAt",
  DROP COLUMN "sampleCompletedAt",
  DROP COLUMN "sampleBinding",
  DROP COLUMN "sampleBindingDigest",
  DROP COLUMN "sampleIdentity",
  ADD CONSTRAINT "MediaCapacityObservation_outcome_check" CHECK (
    ("outcome" = 'observed' AND "reason" IS NULL AND "observedAt" IS NOT NULL AND "totalBytes" IS NOT NULL AND "totalBytes" > 0 AND "availableBytes" IS NOT NULL AND "availableBytes" >= 0 AND "availableBytes" <= "totalBytes")
    OR
    ("outcome" = 'unavailable' AND "reason" IS NOT NULL AND "observedAt" IS NULL AND "totalBytes" IS NULL AND "availableBytes" IS NULL)
  );

-- 3. Drop handoff, storage authority, and legacy writer lease tables.
DROP TABLE IF EXISTS
  "MediaHandoffReceipt",
  "MediaHandoffObservation",
  "MediaHandoffPlan",
  "MediaStorageAuthority",
  "LegacyWriterLease"
CASCADE;

-- 4. Drop PL/pgSQL functions tied to dropped handoff tables and update the
--    remaining series-pack publication functions to use simplified runtime state.
DROP FUNCTION IF EXISTS public."media_library_profile_authorized_v1"(text, "MediaIntent", text, text, text) CASCADE;
DROP FUNCTION IF EXISTS public."media_series_pack_approved_profile_v1"(jsonb, text) CASCADE;

CREATE OR REPLACE FUNCTION media_series_pack_current_policy_v1(p_attempt "AcquisitionAttempt") RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_parent "Operation"; v_value jsonb; v_profile "QualityProfile";
  v_target "MediaIntent"; v_captured jsonb; v_leaf "MediaItem"; v_ids text[]; v_actual_ids text[];
BEGIN
  SELECT o.* INTO STRICT v_parent FROM "Operation" o WHERE o.id=p_attempt."identityEvidence"#>>'{source,seriesPackV1,operationId}' FOR SHARE;
  v_value:=v_parent.payload->'interpretation';
  SELECT q.* INTO STRICT v_profile FROM "QualityProfile" q WHERE q.id=v_value#>>'{profile,id}' FOR SHARE;
  IF NOT COALESCE(v_parent.kind='assess_series_pack_v1' AND v_parent.status='completed' AND v_parent."userId" IS NULL
    AND v_parent.payload->>'interpretationHash'=p_attempt."identityEvidence"#>>'{source,seriesPackV1,interpretationHash}'
    AND v_profile.version=(v_value#>>'{profile,version}')::integer AND (v_parent.payload->>'profileRaw')::jsonb=v_profile.rules
    AND EXISTS (SELECT 1 FROM "QualityProfileVersion" p WHERE p."profileId"=v_profile.id AND p.version=v_profile.version AND p.rules=v_profile.rules)
    AND EXISTS (SELECT 1 FROM "ReleaseCandidate" r WHERE r.id=p_attempt."releaseId" AND r."encryptedSource" IS NOT NULL
      AND (v_parent.payload->>'sourceRaw')::jsonb=jsonb_build_object('providerId',r."providerId",'providerReleaseId',r."providerReleaseId",'title',r.title,'attributes',r.attributes,'source',r."sourceEvidence")),false)
  THEN RAISE EXCEPTION 'Series pack publication current retained source or profile authority changed'; END IF;
  SELECT array_agg(q.id ORDER BY q.id) INTO v_ids FROM unnest(p_attempt."mediaIds") q(id);
  SELECT array_agg(e.id ORDER BY e.id) INTO v_actual_ids FROM "MediaItem" e WHERE e.kind='episode'
    AND e."seasonNumber" IN (SELECT season::text::integer FROM jsonb_array_elements(v_value#>'{range,seasons}') season)
    AND (e."parentId"=v_value->>'seriesId' OR EXISTS (SELECT 1 FROM "MediaItem" s WHERE s.id=e."parentId" AND s.kind='season' AND s."parentId"=v_value->>'seriesId'));
  IF v_ids IS DISTINCT FROM v_actual_ids THEN RAISE EXCEPTION 'Series pack publication complete selected catalog changed'; END IF;
  FOR v_captured IN SELECT item FROM jsonb_array_elements(p_attempt."identityEvidence"#>'{canonical,coordinates,episodes}') item LOOP
    SELECT m.* INTO STRICT v_leaf FROM "MediaItem" m WHERE m.id=v_captured->>'mediaId';
    SELECT t.* INTO STRICT v_target FROM "MediaIntent" t WHERE t."mediaId"=v_leaf.id AND t.edition='default' FOR SHARE;
    IF NOT COALESCE(v_leaf.kind='episode' AND v_leaf."catalogState"='ready' AND (v_leaf."airDate" IS NULL OR v_leaf."airDate"<=clock_timestamp())
      AND v_captured->'seasonNumber'=to_jsonb(v_leaf."seasonNumber") AND v_captured->'episodeNumber'=to_jsonb(v_leaf."episodeNumber")
      AND v_target."profileId"=v_profile.id AND v_target."editionRootId"=v_value->>'seriesId',false)
    THEN RAISE EXCEPTION 'Series pack publication current canonical coordinates or target profile changed'; END IF;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION media_series_pack_publication_scope_v1(p_scope jsonb) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_attempt "AcquisitionAttempt"; v_seal "Operation"; v_target "MediaIntent"; v_leaf text; v_ids text[];
BEGIN
  PERFORM media_plex_assert_deadline();
  SELECT a.* INTO STRICT v_attempt FROM "AcquisitionAttempt" a WHERE a.id=p_scope->>'attemptId' FOR UPDATE;
  SELECT o.* INTO STRICT v_seal FROM "Operation" o WHERE o.id=p_scope#>>'{stagingSeal,operationId}' FOR SHARE;
  SELECT array_agg(q.id ORDER BY q.id) INTO v_ids FROM unnest(v_attempt."mediaIds") q(id);
  IF NOT COALESCE(p_scope->>'schemaVersion'='1' AND p_scope->>'transitionId'=v_attempt.id
    AND p_scope->>'operationId'=v_attempt."coordinatorOperationId" AND p_scope->>'attemptOperationId'=v_attempt."operationId"
    AND p_scope->'birthEpoch'=to_jsonb(v_attempt."recoveryEpoch") AND p_scope->'mediaIds'=to_jsonb(v_ids)
    AND v_attempt.edition='default' AND v_attempt.state NOT IN ('imported','completed','failed','cancelled','obsolete')
    AND v_attempt."identityEvidence"->'source' ? 'seriesPackV1'
    AND v_seal.kind='seal_series_pack_staging_v1' AND v_seal.status='completed' AND v_seal."userId" IS NULL
    AND v_seal."targetId"=v_attempt.id AND v_seal.payload->>'sealHash'=p_scope#>>'{stagingSeal,sealHash}'
    AND v_seal.payload#>>'{seal,operationId}'=p_scope->>'operationId'
    AND v_seal.payload#>>'{seal,filePlanHash}'=p_scope->>'filePlanHash'
    AND (v_seal.payload->>'filePlanRaw')::jsonb=v_attempt."filePlan"
    AND v_seal.payload#>>'{seal,scope,identityHash}'=p_scope->>'identityHash'
    AND v_seal.payload#>>'{seal,scope,observationHash}'=p_scope->>'observationHash'
    AND v_seal.payload#>>'{seal,scope,generationsHash}'=p_scope->>'generationsHash'
    AND (SELECT jsonb_agg(p.row_value->'operationId' ORDER BY p.row_ordinal) FROM jsonb_array_elements(v_attempt."filePlan") WITH ORDINALITY p(row_value,row_ordinal))=p_scope->'entryOperationIds'
    AND EXISTS (SELECT 1 FROM "MediaRuntimeState" r WHERE r.id='singleton' AND r.mode='active' AND r."recoveryEpoch"=v_attempt."recoveryEpoch"),false)
  THEN RAISE EXCEPTION 'Series pack publication requires its actual complete immutable staging seal'; END IF;
  PERFORM media_series_pack_current_policy_v1(v_attempt);
  FOREACH v_leaf IN ARRAY v_ids LOOP
    SELECT t.* INTO STRICT v_target FROM "MediaIntent" t WHERE t."mediaId"=v_leaf AND t.edition='default' FOR SHARE;
    IF NOT COALESCE(v_target."desiredPresence" AND v_target.monitoring AND v_target."intentionallyRemovedAt" IS NULL
      AND v_target."automationEpoch"=v_attempt."recoveryEpoch" AND v_attempt.generations->v_leaf=to_jsonb(v_target.generation)
      AND EXISTS (SELECT 1 FROM "AcquisitionReservation" reservation WHERE reservation."attemptId"=v_attempt.id
        AND reservation."mediaId"=v_leaf AND reservation.edition='default' AND reservation.generation=v_target.generation),false)
    THEN RAISE EXCEPTION 'Series pack publication whole-attempt current consent changed'; END IF;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION media_series_pack_begin_inverse_v1(p_transition_id text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_transition "MediaPublicationTransition"; v_attempt "AcquisitionAttempt"; v_item jsonb;
BEGIN
  PERFORM media_plex_assert_deadline();
  SELECT t.* INTO STRICT v_transition FROM "MediaPublicationTransition" t WHERE t.id=p_transition_id FOR UPDATE;
  SELECT a.* INTO STRICT v_attempt FROM "AcquisitionAttempt" a WHERE a.id=v_transition."attemptId" FOR UPDATE;
  IF NOT COALESCE(v_transition.intent->>'schemaVersion'='3' AND v_transition.outcome IS NULL
    AND v_attempt.state NOT IN ('imported','completed') AND v_attempt."recoveryEpoch"=v_transition."birthEpoch"
    AND v_attempt."coordinatorOperationId"=v_transition.intent#>>'{seriesPackPublication,coordinatorOperationId}'
    AND EXISTS (SELECT 1 FROM "MediaRuntimeState" r WHERE r.id='singleton' AND r.mode='active'
      AND r."recoveryEpoch"=v_transition."birthEpoch"),false)
  THEN RAISE EXCEPTION 'Series pack inverse requires the actual owned uncommitted original attempt'; END IF;
  FOR v_item IN SELECT value FROM jsonb_array_elements(v_transition.intent->'entries') LOOP
    IF NOT COALESCE(((v_item#>>'{entry,previousAssetId}' IS NULL AND v_item->'predecessor'='null'::jsonb) OR
      v_item->'predecessor'=media_series_pack_asset_snapshot_v1(v_item#>>'{entry,previousAssetId}'))
      AND NOT EXISTS (SELECT 1 FROM "LibraryAsset" a WHERE a.id=v_item#>>'{entry,assetId}'),false)
    THEN RAISE EXCEPTION 'Series pack inverse cannot reinterpret committed or changed DB inventory'; END IF;
  END LOOP;
  PERFORM set_config('media.series_pack_publication_write',p_transition_id,true);
END;
$$;
