-- Wave 0 (AI-2014 + Whisperbridge removal):
-- Raise storage/writer lease max lifetime from 120 seconds to 20 minutes
-- (matching evidenceLifetimeMs = 15 minutes) and update the LEGACY_OBSERVER_CONFIG
-- digest after removing media-whisperbridge and updating evidenceLifetimeMs.

ALTER TABLE "MediaCapacityObservation"
  DROP CONSTRAINT "MediaCapacityObservation_mount_result",
  ADD CONSTRAINT "MediaCapacityObservation_mount_result" CHECK ((CASE
    WHEN "mountOutcome" IS NULL THEN
      "mountResultRevision" IS NULL AND "mountReason" IS NULL AND "mountEpoch" IS NULL
      AND "mountCompletedAt" IS NULL AND "mountObservedAt" IS NULL AND "mountExpiresAt" IS NULL
      AND "mountBinding" IS NULL AND "mountBindingDigest" IS NULL AND "mountEvidence" IS NULL
    WHEN "mountOutcome" = 'observed' THEN
      "mountResultRevision" IS NOT NULL AND "mountEpoch" IS NOT NULL AND "mountCompletedAt" IS NOT NULL
      AND "mountReason" IS NULL AND "mountObservedAt" IS NOT NULL AND "mountExpiresAt" IS NOT NULL
      AND "mountObservedAt" <= "mountCompletedAt" AND "mountObservedAt" < "mountExpiresAt"
      AND "mountExpiresAt" <= "mountObservedAt" + INTERVAL '20 minutes'
      AND "mountBinding" IS NOT NULL AND jsonb_typeof("mountBinding") = 'object'
      AND "mountBindingDigest" IS NOT NULL AND "mountBindingDigest" ~ '^[a-f0-9]{64}$'
      AND "mountEvidence" IS NOT NULL AND jsonb_typeof("mountEvidence") = 'object'
    WHEN "mountOutcome" = 'unavailable' THEN
      "mountResultRevision" IS NOT NULL AND "mountEpoch" IS NOT NULL AND "mountCompletedAt" IS NOT NULL
      AND "mountReason" IS NOT NULL AND "mountReason" IN ('mount_observation_failed', 'mount_proof_invalid')
      AND "mountObservedAt" IS NULL AND "mountExpiresAt" IS NULL
      AND "mountBinding" IS NULL AND "mountBindingDigest" IS NULL AND "mountEvidence" IS NULL
    ELSE FALSE END) IS TRUE);

CREATE OR REPLACE FUNCTION media_managed_storage_approval_v1(p_ref jsonb,p_roots jsonb)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_event "ApplicationEvent"; v_approval jsonb; v_root jsonb;
BEGIN
  SELECT * INTO STRICT v_event FROM "ApplicationEvent" WHERE id=p_ref->>'id';
  v_approval:=v_event.payload->'approval';
  IF NOT COALESCE(v_event.kind='managed_storage_approval_v1' AND p_ref->>'kind'='managed'
    AND v_event."actorId"=v_approval->>'actorId'
    AND v_event."dedupeKey"='managed-storage:'||(v_approval->>'recoveryEpoch')||':'||(v_approval->>'runtimeVersion')
    AND v_approval->'schemaVersion'='1'::jsonb
    AND v_event.payload->>'approvalHash'=p_ref->>'planHash'
    AND encode(sha256(convert_to(v_event.payload->>'raw','UTF8')),'hex')=p_ref->>'planHash'
    AND (v_event.payload->>'raw')::jsonb=v_approval
    AND v_approval#>>'{mounts,configurationDigest}'='05695eca7d9157b16ee46e243e451de967e7d2a4db31326a02af787f86e54a87'
    AND jsonb_array_length(v_approval#>'{mounts,mounts}')=2,false)
  THEN RAISE EXCEPTION 'Managed storage original owner approval changed'; END IF;
  FOR v_root IN SELECT r.value FROM jsonb_array_elements(p_roots) r WHERE r.value->'receipt'=p_ref LOOP
    IF (SELECT count(*) FROM jsonb_array_elements(v_approval#>'{mounts,mounts}') m WHERE
      m.value->>'root'=v_root->>'rootPath' AND m.value->>'pvcUid'=v_root->>'pvcUid'
      AND m.value->>'volumeName'=v_root->>'volumeName' AND m.value->>'volumePath'=v_root->>'volumePath')<>1
    THEN RAISE EXCEPTION 'Managed storage differs from its original approved physical root'; END IF;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION media_runtime_proof_v1()
RETURNS TABLE (
  id text,
  "recoveryEpoch" integer,
  "observedAt" timestamp,
  "expiresAt" timestamp,
  "revokedAt" timestamp
) LANGUAGE plpgsql AS $$
DECLARE
  v_runtime "MediaRuntimeState";
  v_roots "MediaStorageAuthority"[];
  v_root "MediaStorageAuthority";
  v_mount jsonb;
  v_evidence jsonb;
  v_approved jsonb;
  v_ref jsonb;
  v_worker text;
  v_observed timestamp;
  v_expires timestamp;
  v_now timestamp := clock_timestamp() AT TIME ZONE 'UTC';
BEGIN
  SELECT r.* INTO STRICT v_runtime FROM "MediaRuntimeState" r WHERE r.id='singleton' FOR SHARE;
  IF v_runtime.mode<>'active' OR NOT v_runtime."ownershipConfirmed"
  THEN RAISE EXCEPTION 'Media runtime is not active'; END IF;

  SELECT array_agg(s ORDER BY s."rootPath") INTO v_roots
    FROM "MediaStorageAuthority" s WHERE s."rootPath" IN ('/data/movies','/data/tv');

  FOR v_root IN SELECT s.* FROM unnest(v_roots) s WHERE s.evidence->>'kind'='native_restore' LOOP
    v_approved:=v_root.evidence->'approvedRoots';
    IF jsonb_typeof(v_approved) IS DISTINCT FROM 'array'
      OR v_root.evidence->'schemaVersion' IS DISTINCT FROM '1'::jsonb
    THEN RAISE EXCEPTION 'Restored storage approval envelope is malformed'; END IF;
    IF jsonb_array_length(v_approved)<>2
      OR (SELECT count(DISTINCT a.value->>'rootPath') FROM jsonb_array_elements(v_approved) a WHERE a.value->>'rootPath' IN ('/data/movies','/data/tv'))<>2
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(v_approved) a WHERE NOT COALESCE(
        length(a.value->>'pvcUid')>0 AND length(a.value->>'volumeName')>0
        AND jsonb_typeof(a.value->'volumePath')='string'
        AND a.value#>>'{receipt,kind}' IN ('legacy','native','managed')
        AND a.value#>>'{receipt,id}' ~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
        AND a.value#>>'{receipt,planHash}' ~ '^[a-f0-9]{64}$',false))
    THEN RAISE EXCEPTION 'Restored storage approval roots are malformed'; END IF;
  END LOOP;

  IF EXISTS (
    SELECT 1 FROM unnest(v_roots) s WHERE s.evidence->>'kind'='canonical_storage' OR (s.evidence->>'kind'='native_restore' AND EXISTS(SELECT 1 FROM jsonb_array_elements(s.evidence->'approvedRoots') a WHERE a.value#>>'{receipt,kind}'='managed'))
  ) THEN
    IF cardinality(v_roots)<>2
    THEN RAISE EXCEPTION 'Media runtime requires both canonical storage roots'; END IF;
    FOREACH v_root IN ARRAY v_roots LOOP
      v_evidence:=v_root.evidence;
      IF v_evidence->>'kind'='native_restore' THEN
        IF v_evidence->'schemaVersion' IS DISTINCT FROM '1'::jsonb
        THEN RAISE EXCEPTION 'Managed restored storage schema changed'; END IF;
        v_approved:=v_evidence->'approvedRoots';
        IF NOT COALESCE(jsonb_array_length(v_approved)=2
          AND (SELECT count(DISTINCT a.value->>'rootPath') FROM jsonb_array_elements(v_approved) a)=2
          AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v_approved) a WHERE a.value#>>'{receipt,kind}' IS DISTINCT FROM 'managed')
          AND EXISTS(SELECT 1 FROM jsonb_array_elements(v_approved) a WHERE a.value->>'rootPath'=v_root."rootPath"
            AND a.value->>'pvcUid'=v_root."pvcUid" AND a.value->>'volumeName'=v_root."volumeName" AND a.value->>'volumePath'=v_root."volumePath"),false)
        THEN RAISE EXCEPTION 'Managed restored storage lost its approved physical roots'; END IF;
        FOR v_ref IN SELECT DISTINCT a.value->'receipt' FROM jsonb_array_elements(v_approved) a LOOP
          PERFORM media_managed_storage_approval_v1(v_ref,v_approved);
        END LOOP;
        v_evidence:=v_evidence->'mounts';
      END IF;
      IF NOT COALESCE(v_evidence->>'kind'='canonical_storage'
        AND v_evidence->>'schemaVersion'='1' AND v_evidence->>'namespace'='media'
        AND v_root."recoveryEpoch"=v_runtime."recoveryEpoch" AND v_root."revokedAt" IS NULL
        AND v_root."observedAt"<=v_now AND v_root."expiresAt">v_now
        AND v_root."expiresAt">v_root."observedAt"
        AND v_root."expiresAt"-v_root."observedAt"<=interval '20 minutes'
        AND ((v_evidence->>'capturedAt')::timestamptz AT TIME ZONE 'UTC')=v_root."observedAt"
        AND ((v_evidence->>'expiresAt')::timestamptz AT TIME ZONE 'UTC')=v_root."expiresAt"
        AND v_evidence->>'configurationDigest'='05695eca7d9157b16ee46e243e451de967e7d2a4db31326a02af787f86e54a87'
        AND jsonb_array_length(v_evidence->'mounts')=2, false)
      THEN RAISE EXCEPTION 'Media runtime storage proof is missing, changed or expired'; END IF;
      SELECT m.value INTO STRICT v_mount
        FROM jsonb_array_elements(v_evidence->'mounts') m WHERE m.value->>'root'=v_root."rootPath";
      IF NOT COALESCE(v_mount->>'deployment'='media-media-files'
        AND v_mount->>'container'='media-files' AND v_mount->>'readOnly'='false'
        AND v_mount->>'pvcUid'=v_root."pvcUid" AND v_mount->>'volumeName'=v_root."volumeName"
        AND v_mount->>'volumePath'=v_root."volumePath" AND v_mount->>'podUid'=v_root."workerPodUid"
        AND length(v_root."workerPodUid")>0
        AND (v_worker IS NULL OR v_worker=v_root."workerPodUid"),false)
      THEN RAISE EXCEPTION 'Media runtime canonical storage identity changed'; END IF;
      v_worker:=v_root."workerPodUid";
      v_observed:=GREATEST(v_observed,v_root."observedAt");
      v_expires:=LEAST(v_expires,v_root."expiresAt");
    END LOOP;
    RETURN QUERY SELECT 'singleton'::text,v_runtime."recoveryEpoch",v_observed,v_expires,NULL::timestamp;
    RETURN;
  END IF;

  RETURN QUERY SELECT l.id,l."recoveryEpoch",l."observedAt",l."expiresAt",l."revokedAt"
    FROM "LegacyWriterLease" l WHERE l.id='singleton'
    AND l."recoveryEpoch"=v_runtime."recoveryEpoch" AND l."revokedAt" IS NULL
    AND l."observedAt"<=v_now AND l."expiresAt">v_now
    AND l."expiresAt"-l."observedAt"<=interval '20 minutes';
  IF NOT FOUND THEN RAISE EXCEPTION 'Media runtime writer proof is missing or expired'; END IF;
END;
$$;

CREATE OR REPLACE FUNCTION media_series_pack_native_storage_original_v1(p_scope jsonb,p_configuration_digest text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_ref jsonb; v_root jsonb; v_receipt jsonb; v_plan jsonb; v_network jsonb; v_mounts jsonb; v_kind text;
BEGIN
  FOR v_ref IN SELECT DISTINCT r.value->'receipt' FROM jsonb_array_elements(p_scope->'storageRoots') r LOOP
    v_kind:=v_ref->>'kind';
    IF v_kind='managed' THEN
      PERFORM media_managed_storage_approval_v1(v_ref,p_scope->'storageRoots');
      IF p_configuration_digest IS DISTINCT FROM '05695eca7d9157b16ee46e243e451de967e7d2a4db31326a02af787f86e54a87'
      THEN RAISE EXCEPTION 'Native pack prior managed storage configuration changed'; END IF;
      CONTINUE;
    END IF;
    IF v_kind='legacy' THEN
      SELECT to_jsonb(r) INTO STRICT v_receipt FROM "MediaHandoffReceipt" r WHERE r.id=v_ref->>'id';
      SELECT to_jsonb(p) INTO STRICT v_plan FROM "MediaHandoffPlan" p WHERE p.id=v_receipt->>'planId';
    ELSIF v_kind='native' THEN
      SELECT to_jsonb(r) INTO STRICT v_receipt FROM "NativeRecoveryReceipt" r WHERE r.id=v_ref->>'id';
      SELECT to_jsonb(p) INTO STRICT v_plan FROM "NativeRecoveryPlan" p WHERE p.id=v_receipt->>'planId';
    ELSE RAISE EXCEPTION 'Native pack storage requires an actual known owner approval kind'; END IF;
    IF NOT COALESCE(v_receipt->>'planHash'=v_ref->>'planHash' AND v_plan->>'planHash'=v_ref->>'planHash'
      AND v_receipt->>'planId'=v_plan->>'id' AND v_plan->>'state'='applied'
      AND v_receipt->'recoveryEpoch'=v_plan->'recoveryEpoch' AND v_plan->'plan'<>'null'::jsonb,false)
    THEN RAISE EXCEPTION 'Native pack storage prior approval changed or was never applied'; END IF;
    v_network:=v_receipt#>'{selection,networkEvidence}';
    IF v_kind='legacy' THEN
      IF v_network->>'configurationDigest' IS DISTINCT FROM p_configuration_digest
      THEN RAISE EXCEPTION 'Native pack prior storage configuration changed'; END IF;
      v_mounts:=v_network->'mounts';
    ELSE
      IF jsonb_typeof(v_network->'mounts')='object' THEN
        IF v_network#>>'{mounts,configurationDigest}' IS DISTINCT FROM p_configuration_digest
        THEN RAISE EXCEPTION 'Native pack prior native storage configuration changed'; END IF;
        v_mounts:=v_network#>'{mounts,mounts}';
      ELSE
        IF v_network->>'configurationDigest' IS DISTINCT FROM p_configuration_digest
        THEN RAISE EXCEPTION 'Native pack prior native storage configuration changed'; END IF;
        v_mounts:=v_network->'mounts';
      END IF;
    END IF;
    FOR v_root IN SELECT r.value FROM jsonb_array_elements(p_scope->'storageRoots') r WHERE r.value->'receipt'=v_ref LOOP
      IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v_mounts) m WHERE
        (CASE WHEN v_kind='legacy' THEN m.value->'canonical' ELSE m.value END)->>'root'=v_root->>'rootPath'
        AND (CASE WHEN v_kind='legacy' THEN m.value->'canonical' ELSE m.value END)->>'pvcUid'=v_root->>'pvcUid'
        AND (CASE WHEN v_kind='legacy' THEN m.value->'canonical' ELSE m.value END)->>'volumeName'=v_root->>'volumeName'
        AND (CASE WHEN v_kind='legacy' THEN m.value->'canonical' ELSE m.value END)->>'volumePath'=v_root->>'volumePath')
      THEN RAISE EXCEPTION 'Native pack current storage identity lacks its actual original approved mount'; END IF;
    END LOOP;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION media_series_pack_native_live_v1(p_scope jsonb,p_network jsonb,p_active boolean)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_runtime "MediaRuntimeState"; v_lease "LegacyWriterLease"; v_root jsonb; v_storage "MediaStorageAuthority"; v_mount jsonb;
BEGIN
  SELECT r.* INTO STRICT v_runtime FROM "MediaRuntimeState" r WHERE r.id='singleton' FOR UPDATE;
  IF v_runtime."recoveryEpoch"<>(p_scope#>>'{request,recoveryEpoch}')::integer
    OR (p_active AND (v_runtime.mode<>'active' OR NOT v_runtime."ownershipConfirmed"))
  THEN RAISE EXCEPTION 'Native pack actual current runtime changed'; END IF;
  IF p_active THEN
    SELECT l.* INTO STRICT v_lease FROM "LegacyWriterLease" l WHERE l.id='singleton' FOR UPDATE;
    IF NOT COALESCE(v_lease."recoveryEpoch"=v_runtime."recoveryEpoch" AND v_lease."revokedAt" IS NULL
      AND (v_lease."observedAt" AT TIME ZONE 'UTC')<=clock_timestamp() AND (v_lease."expiresAt" AT TIME ZONE 'UTC')>clock_timestamp()
      AND v_lease."expiresAt"-v_lease."observedAt"<=interval '20 minutes'
      AND v_lease."targetsDigest"=p_network#>>'{quiescence,targetsDigest}'
      AND v_lease."configurationDigest"=p_network#>>'{mounts,configurationDigest}',false)
    THEN RAISE EXCEPTION 'Native pack actual writer lease changed or expired'; END IF;
  END IF;
  FOR v_root IN SELECT r.value FROM jsonb_array_elements(p_scope->'storageRoots') r LOOP
    SELECT s.* INTO STRICT v_storage FROM "MediaStorageAuthority" s WHERE s."rootPath"=v_root->>'rootPath' FOR UPDATE;
    SELECT m.value INTO STRICT v_mount FROM jsonb_array_elements(p_network#>'{mounts,mounts}') m WHERE m.value->>'root'=v_root->>'rootPath';
    IF NOT COALESCE(v_storage."pvcUid"=v_root->>'pvcUid' AND v_storage."volumeName"=v_root->>'volumeName'
      AND v_storage."volumePath"=v_root->>'volumePath' AND v_mount->>'pvcUid'=v_root->>'pvcUid'
      AND v_mount->>'volumeName'=v_root->>'volumeName' AND v_mount->>'volumePath'=v_root->>'volumePath'
      AND (NOT p_active OR (v_storage."workerPodUid"=v_mount->>'podUid' AND v_storage."revokedAt" IS NULL
        AND v_storage."recoveryEpoch"=v_runtime."recoveryEpoch" AND (v_storage."observedAt" AT TIME ZONE 'UTC')<=clock_timestamp()
        AND (v_storage."expiresAt" AT TIME ZONE 'UTC')>clock_timestamp() AND v_storage."expiresAt"-v_storage."observedAt"<=interval '20 minutes')),false)
    THEN RAISE EXCEPTION 'Native pack actual storage identity or current attestation changed'; END IF;
  END LOOP;
  IF jsonb_array_length(p_scope->'storageRoots')<>2 THEN RAISE EXCEPTION 'Native pack requires both actual approved roots'; END IF;
END;
$$;

CREATE OR REPLACE FUNCTION media_movie_history_scope_current_v3(p_scope jsonb,p_released boolean,p_birth boolean) RETURNS boolean LANGUAGE plpgsql STABLE AS $$
DECLARE v_target "MediaIntent"; v_media "MediaItem"; v_hold "RecoveryHold"; v_asset "LibraryAsset";
  v_adoption "MediaHandoffReceipt"; v_plan "MediaHandoffPlan"; v_pointer "PlexBindingCurrent";
  v_association "PlexAssociationEvidence"; v_runtime "MediaRuntimeState"; v_subject jsonb;
  v_approval "MigrationBundleReview"; v_bundle "MigrationBundle";
  v_delta integer:=CASE WHEN p_released THEN 1 ELSE 0 END;
BEGIN
  IF NOT COALESCE(p_scope->'schemaVersion'='3'::jsonb AND p_scope#>>'{scope,rootMediaId}'=p_scope#>>'{scope,mediaId}'
    AND p_scope#>'{scope,edition}'=p_scope#>'{target,edition}' AND p_scope#>'{scope,mediaId}'=p_scope#>'{target,mediaId}'
    AND p_scope#>'{scope,mediaId}'=p_scope#>'{hold,mediaId}' AND p_scope#>'{scope,edition}'=p_scope#>'{hold,edition}',false) THEN RETURN false; END IF;
  SELECT m.* INTO STRICT v_media FROM "MediaItem" m WHERE m.id=p_scope#>>'{scope,mediaId}';
  SELECT t.* INTO STRICT v_target FROM "MediaIntent" t WHERE t."mediaId"=v_media.id AND t.edition=p_scope#>>'{scope,edition}';
  SELECT h.* INTO STRICT v_hold FROM "RecoveryHold" h WHERE h."mediaId"=v_media.id AND h.edition=v_target.edition;
  SELECT r.* INTO STRICT v_runtime FROM "MediaRuntimeState" r WHERE r.id='singleton';
  SELECT p.* INTO STRICT v_pointer FROM "PlexBindingCurrent" p WHERE p."mediaId"=v_media.id AND p.edition=v_target.edition;
  SELECT a.* INTO STRICT v_association FROM "PlexAssociationEvidence" a WHERE a.id=v_pointer."evidenceId";
  SELECT a.* INTO STRICT v_asset FROM "LibraryAsset" a WHERE a.id=v_association."assetId";
  IF NOT COALESCE(v_media.kind='movie' AND v_media.id=v_target."editionRootId" AND v_asset."editionRootId"=v_media.id
    AND v_asset.edition=v_target.edition AND v_asset.owned AND v_asset.state='published'
    AND v_media.version=(p_scope#>>'{media,version}')::integer+v_delta
    AND v_target.version=(p_scope#>>'{target,version}')::integer+v_delta
    AND v_target.generation=(p_scope#>>'{target,generation}')::integer+v_delta
    AND v_target."automationEpoch"=(p_scope->>'recoveryEpoch')::integer
    AND v_target."desiredPresence"=(p_scope#>>'{target,desiredPresence}')::boolean
    AND v_target.monitoring=(p_scope#>>'{target,monitoring}')::boolean
    AND v_target."libraryMonitoring"=(p_scope#>>'{target,libraryMonitoring}')::boolean
    AND v_target."profileId" IS NOT DISTINCT FROM p_scope#>>'{target,profileId}'
    AND v_target.availability::text=p_scope#>>'{target,availability}'
    AND v_target."intentionallyRemovedAt" IS NOT DISTINCT FROM ((p_scope#>>'{target,intentionallyRemovedAt}')::timestamptz AT TIME ZONE 'UTC')
    AND v_runtime.mode='active' AND v_runtime."ownershipConfirmed" AND v_runtime."recoveryEpoch"=v_target."automationEpoch"
    AND v_runtime.version=(p_scope->>'runtimeVersion')::integer
    AND v_hold."recoveryEpoch"=v_runtime."recoveryEpoch" AND v_hold.version=(p_scope#>>'{hold,version}')::integer+v_delta
    AND v_hold.reason=p_scope#>>'{hold,reason}' AND (v_hold."releasedAt" IS NOT NULL)=p_released
    AND v_pointer."evidenceId"=p_scope#>>'{binding,evidenceId}' AND v_pointer."associationHash"=p_scope#>>'{binding,associationHash}'
    AND v_pointer.revision=(p_scope#>>'{binding,revision}')::integer
    AND v_association."mediaId"=v_media.id AND v_association.edition=v_target.edition
    AND v_association."serverMachineId"=p_scope#>>'{access,serverMachineId}'
    AND v_association.evidence#>>'{access,sectionId}'=p_scope#>>'{access,movieSectionId}'
    AND v_association.evidence#>>'{access,sectionType}'='movie'
    AND v_asset.id=p_scope#>>'{publication,assetId}' AND v_asset.version=(p_scope#>>'{publication,assetVersion}')::integer
    AND media_movie_history_asset_v3(p_scope,v_asset)
    AND EXISTS (SELECT 1 FROM "LegacyWriterLease" l WHERE l.id='singleton' AND l."revokedAt" IS NULL
      AND l."recoveryEpoch"=v_runtime."recoveryEpoch" AND l."observedAt"<=(clock_timestamp() AT TIME ZONE 'UTC')
      AND l."expiresAt">(clock_timestamp() AT TIME ZONE 'UTC')
      AND l."expiresAt"-l."observedAt"<=interval '20 minutes'),false) THEN RETURN false; END IF;
  IF v_target."profileId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "QualityProfile" q WHERE q.id=v_target."profileId"
    AND q.id=p_scope#>>'{profile,id}' AND q.version=(p_scope#>>'{profile,version}')::integer) THEN RETURN false; END IF;
  IF p_birth THEN
    SELECT r.* INTO STRICT v_adoption FROM "MediaHandoffReceipt" r WHERE r.id=p_scope#>>'{adoption,receiptId}';
    SELECT p.* INTO STRICT v_plan FROM "MediaHandoffPlan" p WHERE p.id=v_adoption."planId";
    SELECT b.* INTO STRICT v_approval FROM "MigrationBundleReview" b WHERE b.id=v_plan."bundleReviewId";
    SELECT b.* INTO STRICT v_bundle FROM "MigrationBundle" b WHERE b.id=v_approval."bundleId";
    IF NOT COALESCE(v_plan.state='applied' AND v_adoption."recoveryEpoch"=v_runtime."recoveryEpoch"
      AND v_adoption."actorId"=p_scope#>>'{adoption,actorId}' AND v_plan."actorId"=v_adoption."actorId"
      AND v_adoption."planId"=p_scope#>>'{adoption,planId}' AND v_adoption."planHash"=p_scope#>>'{adoption,planHash}'
      AND v_plan."planHash"=v_adoption."planHash" AND v_adoption.selection->'scope'=v_plan.scope
      AND (p_scope#>>'{adoption,planRaw}')::jsonb=v_plan.plan
      AND encode(sha256(convert_to(p_scope#>>'{adoption,planRaw}','UTF8')),'hex')=v_plan."planHash"
      AND v_adoption.selection->'fileEvidence'=v_plan.plan->'files'
      AND ((v_adoption.selection->'schemaVersion'='2'::jsonb AND v_adoption.selection->'networkEvidence'=v_plan.plan->'network')
        OR (v_adoption.selection->'schemaVersion'='3'::jsonb
          AND (v_adoption.selection->'networkEvidence')-'plex'=(v_plan.plan->'network')-'plex'
          AND v_adoption.selection->'plexEdits' IS NOT NULL))
      AND v_plan.scope#>>'{request,purpose}'='migration' AND v_bundle.manifest->'schemaVersion'='2'::jsonb
      AND v_bundle.manifest->>'purpose'='initial_library' AND v_bundle."bundleHash"=v_bundle.manifest->>'bundleHash'
      AND v_approval."reportHash"=v_approval.report->>'reportHash' AND v_approval.report->>'bundleHash'=v_bundle."bundleHash"
      AND v_plan.scope#>>'{request,bundleReviewId}'=v_approval.id
      AND v_plan.scope#>>'{request,reportHash}'=v_approval."reportHash" AND v_plan.scope#>>'{request,bundleHash}'=v_bundle."bundleHash"
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_adoption.selection#>'{scope,targets}') AS a(value)
        WHERE a.value->>'mediaId'=v_media.id AND a.value->>'edition'=v_target.edition)
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_adoption.selection#>'{scope,files}') AS a(value)
        WHERE a.value->>'assetId'=p_scope#>>'{adoption,assetId}' AND a.value->>'libraryKind'='movies'
          AND a.value->>'edition'=v_target.edition AND a.value->'mediaIds'=jsonb_build_array(v_media.id))
      AND (SELECT count(*)=1 FROM jsonb_array_elements(v_adoption.selection->'assets') AS a(value)
        WHERE a.value->>'id'=p_scope#>>'{adoption,assetId}' AND a.value=(p_scope#>>'{adoption,assetRaw}')::jsonb)
      AND encode(sha256(convert_to(p_scope#>>'{adoption,assetRaw}','UTF8')),'hex')=p_scope#>>'{adoption,bindingHash}'
      AND media_movie_subtitle_parent(p_scope->'publication',v_asset,p_scope->'scope'),false) THEN RETURN false; END IF;
    IF jsonb_array_length(p_scope->'blockers')=0 AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_approval.report->'entries') AS a(value)
    WHERE a.value#>>'{sourceRecord,kind}'='request'
      AND a.value#>'{sourceRecord,active}'='true'::jsonb
      AND ((a.value->'mediaIds') @> jsonb_build_array(v_media.id)
        OR media_movie_history_coordinates_v3(a.value->'sourceRecord',v_media.id,false))
      AND NOT EXISTS (SELECT 1 FROM "MigrationRecord" r JOIN "MigrationCapture" c ON c.id=r."captureId"
        WHERE c."manifestHash"=a.value->>'captureHash' AND r."provenanceKey"=a.value->>'provenanceKey'
          AND r."observationHash"=a.value->>'observationHash')) THEN RETURN false; END IF;
  END IF;
  IF (SELECT count(*) FROM "MediaUser")<>jsonb_array_length(p_scope->'householdRoster')
    OR (SELECT count(DISTINCT a.value->>'id') FROM jsonb_array_elements(p_scope->'householdRoster') AS a(value))<>jsonb_array_length(p_scope->'householdRoster')
    OR (SELECT count(DISTINCT a.value->>'id') FROM jsonb_array_elements(p_scope->'users') AS a(value))<>jsonb_array_length(p_scope->'users')
    OR jsonb_array_length(p_scope->'householdRoster')>100 THEN RETURN false; END IF;
  FOR v_subject IN SELECT a.value FROM jsonb_array_elements(p_scope->'householdRoster') AS a(value) LOOP
    IF NOT COALESCE(media_movie_history_subject_v3(v_subject),false) THEN RETURN false; END IF;
    IF v_subject->'applicableMediaIds'=jsonb_build_array(v_media.id) THEN
      IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_scope->'users') AS a(value) WHERE a.value=v_subject) THEN RETURN false; END IF;
    ELSIF v_subject->'applicableMediaIds'='[]'::jsonb THEN
      IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_scope->'excludedPairs') AS a(value)
        WHERE a.value->>'userId'=v_subject->>'id' AND a.value->>'mediaId'=v_media.id
          AND a.value->>'reason'='fresh_scope_denial_without_relevant_claim')
        OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_scope->'users') AS a(value) WHERE a.value->>'id'=v_subject->>'id')
        OR EXISTS (SELECT 1 FROM "MediaRequest" r WHERE r."mediaId"=v_media.id AND r.edition=v_target.edition AND r."userId"=v_subject->>'id')
        OR EXISTS (SELECT 1 FROM "RetentionHold" h WHERE h."mediaId"=v_media.id AND h.edition=v_target.edition AND h."userId"=v_subject->>'id')
        OR EXISTS (SELECT 1 FROM "MigrationRecord" r JOIN LATERAL (
          SELECT b."userId" FROM "LegacyRequesterBinding" b WHERE b."captureId"=r."captureId"
            AND b."requesterSourceId"=r.payload->>'requesterSourceId' ORDER BY b.revision DESC LIMIT 1
          ) b ON true
          WHERE b."userId"=v_subject->>'id' AND r.kind='request' AND r.payload->'active'='true'::jsonb
            AND media_movie_history_coordinates_v3(r.payload,v_media.id,false))
        OR NOT EXISTS (SELECT 1 FROM "PlexIdentityMapping" m WHERE m."userId"=v_subject->>'id'
          AND m."serverMachineId"=p_scope#>>'{access,serverMachineId}' AND m."verifiedAt"<=(clock_timestamp() AT TIME ZONE 'UTC')
          AND m."verifiedAt">(clock_timestamp() AT TIME ZONE 'UTC')-interval '5 minutes'
          AND ((m.kind='account' AND m."homeUserId" IS NULL AND NOT m."plexRestricted") OR (m.kind='managed' AND m."homeUserId" IS NOT NULL))
          AND (NOT (m."permittedSectionIds" @> ARRAY[(p_scope#>>'{access,movieSectionId}')]::text[])
            OR NOT (m."permittedMediaKinds" @> ARRAY['movie']::text[]))) THEN RETURN false; END IF;
    ELSE RETURN false; END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_scope->'users') AS a(value)
    WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_scope->'householdRoster') AS b(value) WHERE b.value=a.value)) THEN RETURN false; END IF;
  RETURN media_movie_history_definition_v3(p_scope) AND media_movie_history_inventory_v3(p_scope) AND media_movie_history_claims_v3(p_scope);
END;
$$;
