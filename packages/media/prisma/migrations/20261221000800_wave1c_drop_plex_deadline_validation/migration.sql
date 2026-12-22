-- Wave 1C: Drop PlexDeadlineValidation and remove media_plex_assert_deadline()
-- from the remaining series-pack PL/pgSQL functions.

CREATE OR REPLACE FUNCTION public.media_series_pack_begin_commit_v1(p_transition_id text)
 RETURNS void
 LANGUAGE plpgsql
AS $function$
DECLARE v_transition "MediaPublicationTransition";
BEGIN
  SELECT t.* INTO STRICT v_transition FROM "MediaPublicationTransition" t WHERE t.id=p_transition_id FOR UPDATE;
  IF v_transition.intent->>'schemaVersion'<>'3' OR v_transition.outcome IS NOT NULL
  THEN RAISE EXCEPTION 'Series pack publication commit requires its original unsettled v3 intent'; END IF;
  PERFORM media_series_pack_intent_closure_v1(v_transition.intent);
  PERFORM set_config('media.series_pack_publication_write',p_transition_id,true);
END;
$function$;

CREATE OR REPLACE FUNCTION public.media_series_pack_begin_inverse_v1(p_transition_id text)
 RETURNS void
 LANGUAGE plpgsql
AS $function$
DECLARE v_transition "MediaPublicationTransition"; v_attempt "AcquisitionAttempt"; v_item jsonb;
BEGIN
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
$function$;

CREATE OR REPLACE FUNCTION public.media_series_pack_publication_scope_v1(p_scope jsonb)
 RETURNS void
 LANGUAGE plpgsql
AS $function$
DECLARE v_attempt "AcquisitionAttempt"; v_seal "Operation"; v_target "MediaIntent"; v_leaf text; v_ids text[];
BEGIN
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
$function$;

DROP FUNCTION IF EXISTS public."media_plex_assert_deadline"() CASCADE;

DROP TABLE IF EXISTS "PlexDeadlineValidation" CASCADE;
