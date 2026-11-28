ALTER TABLE "QualityProfile" ADD COLUMN "replacedByProfileId" TEXT;

ALTER TABLE "QualityProfile"
  ADD CONSTRAINT "QualityProfile_replacedByProfileId_fkey"
  FOREIGN KEY ("replacedByProfileId") REFERENCES "QualityProfile"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- The original receipt still grants monitoring and coverage. A current
-- preference may come from its designated successor, a recorded owner
-- assignment, or a leaf projected from the same approved series policy.
CREATE FUNCTION media_library_profile_authorized_v1(
  approved_profile_id text,
  target "MediaIntent",
  guide_kind text,
  projection_series_id text DEFAULT NULL,
  projection_receipt_id text DEFAULT NULL
) RETURNS boolean LANGUAGE plpgsql STABLE AS $$
DECLARE owner_choice "ApplicationEvent";
BEGIN
  IF approved_profile_id IS NULL OR target."profileId" IS NULL THEN
    RETURN false;
  END IF;
  IF approved_profile_id=target."profileId" THEN RETURN true; END IF;
  IF NOT EXISTS (SELECT 1 FROM "QualityProfile" p WHERE p.id=target."profileId"
    AND p."replacedByProfileId" IS NULL AND p.rules#>>'{managedGuide,kind}'=guide_kind)
  THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM "QualityProfile" p WHERE p.id=approved_profile_id
    AND p."replacedByProfileId"=target."profileId")
  THEN RETURN true; END IF;
  IF target.edition<>'default' THEN RETURN false; END IF;
  SELECT e.* INTO owner_choice FROM "ApplicationEvent" e
    WHERE e."mediaId"=target."mediaId" AND e.kind='quality_profile_assigned'
      AND e.payload->'automationEpoch'=to_jsonb(target."automationEpoch")
    ORDER BY e.payload->'generation' DESC, e.id LIMIT 1;
  IF FOUND THEN
    RETURN COALESCE(owner_choice."actorId" IS NOT NULL
      AND owner_choice.payload->>'profileId'=target."profileId"
      AND jsonb_typeof(owner_choice.payload->'generation')='number'
      AND (owner_choice.payload->>'generation')::numeric BETWEEN 1 AND target.generation,false);
  END IF;
  IF projection_series_id IS NULL OR projection_receipt_id IS NULL THEN
    RETURN false;
  END IF;
  RETURN (SELECT count(*)=1 FROM "ApplicationEvent" e
    WHERE e."mediaId"=target."mediaId" AND e.kind='library_series_episode_monitored_v1'
      AND e.payload->>'seriesId'=projection_series_id
      AND e.payload->>'receiptId'=projection_receipt_id
      AND e.payload->>'profileId'=target."profileId"
      AND e.payload->'recoveryEpoch'=to_jsonb(target."automationEpoch")
      AND jsonb_typeof(e.payload->'generation')='number'
      AND (e.payload->>'generation')::numeric BETWEEN 1 AND target.generation);
END;
$$;

CREATE OR REPLACE FUNCTION media_managed_movie_birth() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE proof JSONB; approval "MediaHandoffReceipt"; target "MediaIntent";
  selected JSONB; imported JSONB; association "PlexAssociationEvidence";
BEGIN
  IF TG_OP='UPDATE' THEN
    IF (NEW.id,NEW."releaseId",NEW."sponsorRequestId",NEW."mediaIds",NEW.edition,
        NEW."operationId",NEW."createdAt",NEW."movieEditionChoiceId",NEW."movieEditionChoiceRevision",NEW."movieEditionAuthority")
      IS DISTINCT FROM
       (OLD.id,OLD."releaseId",OLD."sponsorRequestId",OLD."mediaIds",OLD.edition,
        OLD."operationId",OLD."createdAt",OLD."movieEditionChoiceId",OLD."movieEditionChoiceRevision",OLD."movieEditionAuthority")
    THEN RAISE EXCEPTION 'Managed acquisition birth is immutable'; END IF;
    RETURN NEW;
  END IF;
  NEW."createdAt" := clock_timestamp();
  proof := NEW."movieEditionAuthority";
  SELECT * INTO STRICT approval FROM "MediaHandoffReceipt" WHERE id=proof->>'receiptId';
  SELECT * INTO STRICT target FROM "MediaIntent" WHERE "mediaId"=proof->>'mediaId' AND edition=NEW.edition;
  SELECT * INTO STRICT association FROM "PlexAssociationEvidence" WHERE id=proof#>>'{binding,evidenceId}';
  SELECT item INTO STRICT selected FROM jsonb_array_elements(approval.selection#>'{scope,media}') item WHERE item->>'mediaId'=target."mediaId";
  SELECT item INTO STRICT imported FROM jsonb_array_elements(approval.selection#>'{scope,targets}') item WHERE item->>'mediaId'=target."mediaId" AND item->>'edition'=NEW.edition;
  IF NOT COALESCE(NEW."sponsorRequestId" IS NULL AND NEW."movieEditionChoiceId" IS NULL AND NEW."movieEditionChoiceRevision" IS NULL
    AND NEW."identityEvidence"->'management'=proof AND proof->>'schemaVersion'='2' AND proof->>'kind'='library_management'
    AND proof ?& ARRAY['schemaVersion','kind','rootMediaId','mediaId','edition','receiptId','planId','planHash','selectionHash','actorId','serverMachineId','sectionId','binding','profileId','profileVersionAtCapture','targetGenerationAtCapture','birthEpoch']
    AND proof - ARRAY['schemaVersion','kind','rootMediaId','mediaId','edition','receiptId','planId','planHash','selectionHash','actorId','serverMachineId','sectionId','binding','profileId','profileVersionAtCapture','targetGenerationAtCapture','birthEpoch']='{}'::jsonb
    AND proof->>'selectionHash' ~ '^[a-f0-9]{64}$'
    AND proof#>'{binding,scope}'=jsonb_build_object('mediaId',target."mediaId",'edition',NEW.edition)
    AND cardinality(NEW."mediaIds")=1 AND NEW."mediaIds"[1]=target."mediaId"
    AND proof->>'rootMediaId'=target."mediaId" AND target."editionRootId"=target."mediaId" AND proof->>'edition'=NEW.edition
    AND EXISTS (SELECT 1 FROM "MediaItem" WHERE id=target."mediaId" AND kind='movie')
    AND EXISTS (SELECT 1 FROM "MediaUser" WHERE id=approval."actorId" AND role='owner' AND NOT restricted)
    AND selected->'monitored'='true'::jsonb AND target.monitoring AND target."desiredPresence" AND target."intentionallyRemovedAt" IS NULL
    AND media_library_profile_authorized_v1(selected->>'profileId',target,'movie') AND proof->>'profileId'=target."profileId"
    AND EXISTS (SELECT 1 FROM "QualityProfile" WHERE id=target."profileId" AND to_jsonb(version)=proof->'profileVersionAtCapture')
    AND approval."recoveryEpoch"=NEW."recoveryEpoch" AND target."automationEpoch"=NEW."recoveryEpoch" AND proof->'birthEpoch'=to_jsonb(NEW."recoveryEpoch")
    AND approval."planId"=proof->>'planId' AND approval."planHash"=proof->>'planHash' AND approval."actorId"=proof->>'actorId'
    AND proof->'targetGenerationAtCapture'=to_jsonb(target.generation) AND NEW.generations->target."mediaId"=to_jsonb(target.generation)
    AND association."mediaId"=target."mediaId" AND association.edition=NEW.edition
    AND association."associationHash"=proof#>>'{binding,associationHash}' AND association."serverMachineId"=proof->>'serverMachineId'
    AND association.evidence#>>'{access,sectionId}'=proof->>'sectionId'
    AND EXISTS (SELECT 1 FROM "PlexBindingCurrent" b WHERE b."mediaId"=target."mediaId" AND b.edition=NEW.edition AND b."evidenceId"=association.id AND to_jsonb(b.revision)=proof#>'{binding,revision}')
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(approval.selection#>'{scope,files}') f WHERE f->>'libraryKind'='movies' AND f->>'edition'=NEW.edition AND f->'mediaIds'=jsonb_build_array(target."mediaId"))
    AND EXISTS (SELECT 1 FROM "MediaHandoffPlan" p WHERE p.id=approval."planId" AND p.state='applied' AND p."planHash"=approval."planHash"),false)
  THEN RAISE EXCEPTION 'Managed acquisition requires exact current owner-approved library policy'; END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION media_library_episode_acquisition() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE proof JSONB; approval "MediaHandoffReceipt"; association "PlexAssociationEvidence";
  series "MediaItem"; root_target "MediaIntent"; selected JSONB; captured JSONB; leaf "MediaItem"; target "MediaIntent"; previous_id TEXT := '';
BEGIN
  proof := NEW."identityEvidence"->'management';
  SELECT * INTO STRICT approval FROM "MediaHandoffReceipt" WHERE id=proof->>'receiptId';
  SELECT * INTO STRICT series FROM "MediaItem" WHERE id=proof->>'seriesId';
  SELECT * INTO root_target FROM "MediaIntent" WHERE "mediaId"=series.id AND edition='default';
  SELECT * INTO STRICT association FROM "PlexAssociationEvidence" WHERE id=proof#>>'{association,evidenceId}';
  IF NOT COALESCE(NEW."sponsorRequestId" IS NULL AND NEW.edition='default'
    AND NEW."movieEditionChoiceId" IS NULL AND NEW."movieEditionChoiceRevision" IS NULL AND NEW."movieEditionAuthority" IS NULL
    AND proof->>'schemaVersion'='1' AND proof->>'kind'='library_series_management'
    AND series.kind='series' AND series."catalogState"='ready'
    AND NEW."identityEvidence"#>>'{canonical,kind}'='series' AND NEW."identityEvidence"#>>'{canonical,coordinates,seriesId}'=series.id
    AND proof->'birthEpoch'=to_jsonb(NEW."recoveryEpoch") AND NEW."identityEvidence"->'birthEpoch'=to_jsonb(NEW."recoveryEpoch")
    AND approval."recoveryEpoch"=NEW."recoveryEpoch" AND approval."planId"=proof->>'planId' AND approval."planHash"=proof->>'planHash' AND approval."actorId"=proof->>'actorId'
    AND EXISTS (SELECT 1 FROM "MediaHandoffPlan" p WHERE p.id=approval."planId" AND p.state='applied' AND p."planHash"=approval."planHash")
    AND EXISTS (SELECT 1 FROM "MediaUser" u WHERE u.id=approval."actorId" AND u.role='owner' AND NOT u.restricted)
    AND EXISTS (SELECT 1 FROM "QualityProfile" p WHERE p.id=proof->>'profileId' AND to_jsonb(p.version)=proof->'profileVersionAtCapture')
    AND NEW.failure->>'profileId'=proof->>'profileId' AND NEW.failure->'profileVersion'=proof->'profileVersionAtCapture'
    AND cardinality(NEW."mediaIds") BETWEEN 1 AND 100
    AND NEW."identityEvidence"->'coverage'=to_jsonb(NEW."mediaIds")
    AND jsonb_array_length(proof->'targets')=cardinality(NEW."mediaIds")
    AND proof->'rootGenerationAtCapture'=COALESCE(to_jsonb(root_target.generation),'null'::jsonb)
    AND (root_target."mediaId" IS NULL OR root_target.generation=0 OR (root_target."desiredPresence" AND root_target.monitoring AND root_target."intentionallyRemovedAt" IS NULL AND root_target."automationEpoch"=NEW."recoveryEpoch"))
    AND proof->>'selectionHash' ~ '^[a-f0-9]{64}$'
    AND association."associationHash"=proof#>>'{association,associationHash}' AND association."serverMachineId"=proof->>'serverMachineId'
    AND association.evidence->>'kind'='episode' AND association.evidence->>'editionRootId'=series.id
    AND association.evidence#>>'{access,sectionId}'=proof->>'sectionId'
    AND association.evidence#>'{hierarchy,show,guids}' @> jsonb_build_array('tmdb://' || series."tmdbId"::text)
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(approval.selection#>'{scope,files}') f WHERE f->>'libraryKind'='tv' AND f->>'assetId'=association."assetId" AND f->'mediaIds' @> to_jsonb(association."mediaId"))
    AND NEW."identityEvidence"#>>'{source,releaseId}'=NEW."releaseId"
    AND EXISTS (SELECT 1 FROM "ReleaseCandidate" r WHERE r.id=NEW."releaseId" AND r."sourceEvidence" IS NOT NULL AND r."encryptedSource" IS NOT NULL), false)
  THEN RAISE EXCEPTION 'Managed episode acquisition requires actual current library approval'; END IF;
  FOR captured IN SELECT value FROM jsonb_array_elements(proof->'targets') LOOP
    IF captured->>'mediaId' <= previous_id THEN RAISE EXCEPTION 'Managed episode coverage must be distinct and sorted'; END IF;
    previous_id := captured->>'mediaId';
    SELECT * INTO STRICT leaf FROM "MediaItem" WHERE id=previous_id;
    SELECT * INTO STRICT target FROM "MediaIntent" WHERE "mediaId"=leaf.id AND edition='default';
    SELECT item INTO STRICT selected FROM jsonb_array_elements(approval.selection#>'{scope,media}') item WHERE item->>'mediaId'=leaf.id;
    IF NOT COALESCE(leaf.id=ANY(NEW."mediaIds") AND leaf.kind='episode' AND leaf."catalogState"='ready'
      AND (leaf."parentId"=series.id OR EXISTS (SELECT 1 FROM "MediaItem" season WHERE season.id=leaf."parentId" AND season.kind='season' AND season."parentId"=series.id))
      AND selected->'monitored'='true'::jsonb
      AND media_library_profile_authorized_v1(selected->>'profileId',target,'series')
      AND target."profileId"=proof->>'profileId' AND target."desiredPresence" AND target.monitoring AND target."intentionallyRemovedAt" IS NULL
      AND target."editionRootId"=series.id AND target."automationEpoch"=NEW."recoveryEpoch"
      AND to_jsonb(target.generation)=captured->'generation' AND NEW.generations->leaf.id=captured->'generation'
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(NEW."identityEvidence"#>'{canonical,coordinates,episodes}') e WHERE e->>'mediaId'=leaf.id),false)
    THEN RAISE EXCEPTION 'Managed episode acquisition lost approved coverage or current policy'; END IF;
  END LOOP;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION media_library_series_acquisition() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE proof JSONB; approval "MediaHandoffReceipt"; association "PlexAssociationEvidence";
  series "MediaItem"; root_target "MediaIntent"; selected JSONB; captured JSONB; leaf "MediaItem"; target "MediaIntent"; previous_id TEXT := '';
BEGIN
  PERFORM media_plex_assert_deadline();
  proof := NEW."identityEvidence"->'management';
  SELECT * INTO STRICT approval FROM "MediaHandoffReceipt" WHERE id=proof->>'receiptId';
  SELECT * INTO STRICT series FROM "MediaItem" WHERE id=proof->>'seriesId';
  SELECT * INTO STRICT root_target FROM "MediaIntent" WHERE "mediaId"=series.id AND edition='default';
  SELECT item INTO STRICT selected FROM jsonb_array_elements(approval.selection#>'{scope,media}') item WHERE item->>'mediaId'=series.id;
  SELECT * INTO STRICT association FROM "PlexAssociationEvidence" WHERE id=proof#>>'{association,evidenceId}';
  IF NOT COALESCE(NEW."sponsorRequestId" IS NULL AND NEW.edition='default'
    AND NEW."movieEditionChoiceId" IS NULL AND NEW."movieEditionChoiceRevision" IS NULL AND NEW."movieEditionAuthority" IS NULL
    AND proof->>'schemaVersion'='2' AND proof->>'kind'='library_series_management' AND proof->>'policyScope'='series'
    AND series.kind='series' AND series."catalogState"='ready'
    AND NEW."identityEvidence"#>>'{canonical,kind}'='series' AND NEW."identityEvidence"#>>'{canonical,coordinates,seriesId}'=series.id
    AND proof->'birthEpoch'=to_jsonb(NEW."recoveryEpoch") AND NEW."identityEvidence"->'birthEpoch'=to_jsonb(NEW."recoveryEpoch")
    AND approval."recoveryEpoch"=NEW."recoveryEpoch" AND approval."planId"=proof->>'planId' AND approval."planHash"=proof->>'planHash' AND approval."actorId"=proof->>'actorId'
    AND EXISTS (SELECT 1 FROM "MediaHandoffPlan" p WHERE p.id=approval."planId" AND p.state='applied' AND p."planHash"=approval."planHash")
    AND approval.selection#>'{scope,targets}' @> jsonb_build_array(jsonb_build_object('mediaId',series.id,'edition','default'))
    AND approval.selection#>'{scope,request,seriesMonitoring}' @> jsonb_build_array(jsonb_build_object('schemaVersion',1,'seriesId',series.id,'includeFutureEpisodes',true,'includeSpecials',proof->'includeSpecials'))
    AND selected->'monitored'='true'::jsonb
    AND media_library_profile_authorized_v1(selected->>'profileId',root_target,'series')
    AND EXISTS (SELECT 1 FROM "MediaUser" u WHERE u.id=approval."actorId" AND u.role='owner' AND NOT u.restricted)
    AND EXISTS (SELECT 1 FROM "QualityProfile" p WHERE p.id=proof->>'profileId' AND to_jsonb(p.version)=proof->'profileVersionAtCapture')
    AND NEW.failure->>'profileId'=proof->>'profileId' AND NEW.failure->'profileVersion'=proof->'profileVersionAtCapture'
    AND cardinality(NEW."mediaIds") BETWEEN 1 AND 100
    AND NEW."identityEvidence"->'coverage'=to_jsonb(NEW."mediaIds")
    AND jsonb_array_length(proof->'targets')=cardinality(NEW."mediaIds")
    AND proof->'rootGenerationAtCapture'=to_jsonb(root_target.generation) AND root_target.generation>0
    AND root_target."desiredPresence" AND root_target.monitoring AND root_target."libraryMonitoring" AND root_target."intentionallyRemovedAt" IS NULL
    AND root_target."automationEpoch"=NEW."recoveryEpoch" AND root_target."editionRootId"=series.id
    AND proof->>'selectionHash' ~ '^[a-f0-9]{64}$'
    AND association."associationHash"=proof#>>'{association,associationHash}' AND association."serverMachineId"=proof->>'serverMachineId'
    AND association.evidence->>'kind'='episode' AND association.evidence->>'editionRootId'=series.id
    AND association.evidence#>>'{access,sectionId}'=proof->>'sectionId'
    AND association.evidence#>'{hierarchy,show,guids}' @> jsonb_build_array('tmdb://' || series."tmdbId"::text)
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(approval.selection#>'{scope,files}') f WHERE f->>'libraryKind'='tv' AND f->>'assetId'=association."assetId" AND f->'mediaIds' @> to_jsonb(association."mediaId"))
    AND NEW."identityEvidence"#>>'{source,releaseId}'=NEW."releaseId"
    AND EXISTS (SELECT 1 FROM "ReleaseCandidate" r WHERE r.id=NEW."releaseId" AND r."sourceEvidence" IS NOT NULL AND r."encryptedSource" IS NOT NULL), false)
  THEN RAISE EXCEPTION 'Managed series acquisition requires an actual approved series policy'; END IF;
  FOR captured IN SELECT value FROM jsonb_array_elements(proof->'targets') LOOP
    IF captured->>'mediaId' <= previous_id THEN RAISE EXCEPTION 'Managed episode coverage must be distinct and sorted'; END IF;
    previous_id := captured->>'mediaId';
    SELECT * INTO STRICT leaf FROM "MediaItem" WHERE id=previous_id;
    SELECT * INTO STRICT target FROM "MediaIntent" WHERE "mediaId"=leaf.id AND edition='default';
    IF NOT COALESCE(leaf.id=ANY(NEW."mediaIds") AND leaf.kind='episode' AND leaf."catalogState"='ready'
      AND leaf."seasonNumber" IS NOT NULL AND leaf."episodeNumber" IS NOT NULL
      AND (leaf."seasonNumber"<>0 OR proof->'includeSpecials'='true'::jsonb)
      AND (leaf."parentId"=series.id OR EXISTS (SELECT 1 FROM "MediaItem" season WHERE season.id=leaf."parentId" AND season.kind='season' AND season."parentId"=series.id))
      AND target."profileId"=proof->>'profileId'
      AND (target."profileId"=root_target."profileId" OR media_library_profile_authorized_v1(
        selected->>'profileId',target,'series',series.id,approval.id))
      AND target."desiredPresence" AND target.monitoring AND target."libraryMonitoring" AND target."intentionallyRemovedAt" IS NULL
      AND target."editionRootId"=series.id AND target."automationEpoch"=NEW."recoveryEpoch"
      AND to_jsonb(target.generation)=captured->'generation' AND NEW.generations->leaf.id=captured->'generation'
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(NEW."identityEvidence"#>'{canonical,coordinates,episodes}') e WHERE e->>'mediaId'=leaf.id),false)
    THEN RAISE EXCEPTION 'Managed series acquisition lost exact current episode policy'; END IF;
  END LOOP;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION media_library_batch_leaf_policy(candidate "AcquisitionAttempt") RETURNS void LANGUAGE plpgsql AS $$
DECLARE proof JSONB; approval "MediaHandoffReceipt"; association "PlexAssociationEvidence";
  series "MediaItem"; root_target "MediaIntent"; selected JSONB; captured JSONB;
  leaf "MediaItem"; target "MediaIntent"; previous_id TEXT := '';
BEGIN
  PERFORM media_plex_assert_deadline();
  proof := candidate."identityEvidence"->'management';
  SELECT * INTO STRICT approval FROM "MediaHandoffReceipt" WHERE id=proof->>'receiptId';
  SELECT * INTO STRICT series FROM "MediaItem" WHERE id=proof->>'seriesId';
  SELECT * INTO root_target FROM "MediaIntent" WHERE "mediaId"=series.id AND edition='default';
  SELECT * INTO STRICT association FROM "PlexAssociationEvidence" WHERE id=proof#>>'{association,evidenceId}';
  IF NOT COALESCE(candidate."sponsorRequestId" IS NULL AND candidate.edition='default'
    AND candidate."movieEditionChoiceId" IS NULL AND candidate."movieEditionChoiceRevision" IS NULL AND candidate."movieEditionAuthority" IS NULL
    AND proof->>'schemaVersion'='1' AND proof->>'kind'='library_series_management'
    AND series.kind='series' AND series."catalogState"='ready'
    AND candidate."identityEvidence"#>>'{canonical,kind}'='series' AND candidate."identityEvidence"#>>'{canonical,coordinates,seriesId}'=series.id
    AND proof->'birthEpoch'=to_jsonb(candidate."recoveryEpoch") AND candidate."identityEvidence"->'birthEpoch'=to_jsonb(candidate."recoveryEpoch")
    AND approval."recoveryEpoch"=candidate."recoveryEpoch" AND approval."planId"=proof->>'planId' AND approval."planHash"=proof->>'planHash' AND approval."actorId"=proof->>'actorId'
    AND EXISTS (SELECT 1 FROM "MediaHandoffPlan" p WHERE p.id=approval."planId" AND p.state='applied' AND p."planHash"=approval."planHash")
    AND EXISTS (SELECT 1 FROM "MediaUser" u WHERE u.id=approval."actorId" AND u.role='owner' AND NOT u.restricted)
    AND EXISTS (SELECT 1 FROM "QualityProfile" p WHERE p.id=proof->>'profileId' AND to_jsonb(p.version)=proof->'profileVersionAtCapture')
    AND candidate.failure->>'profileId'=proof->>'profileId' AND candidate.failure->'profileVersion'=proof->'profileVersionAtCapture'
    AND cardinality(candidate."mediaIds") BETWEEN 1 AND 100
    AND candidate."identityEvidence"->'coverage'=to_jsonb(candidate."mediaIds")
    AND jsonb_array_length(proof->'targets')=cardinality(candidate."mediaIds")
    AND proof->'rootGenerationAtCapture'=COALESCE(to_jsonb(root_target.generation),'null'::jsonb)
    AND (root_target."mediaId" IS NULL OR root_target.generation=0 OR (root_target."desiredPresence" AND root_target.monitoring AND root_target."intentionallyRemovedAt" IS NULL AND root_target."automationEpoch"=candidate."recoveryEpoch"))
    AND proof->>'selectionHash' ~ '^[a-f0-9]{64}$'
    AND association."associationHash"=proof#>>'{association,associationHash}' AND association."serverMachineId"=proof->>'serverMachineId'
    AND association.evidence->>'kind'='episode' AND association.evidence->>'editionRootId'=series.id
    AND association.evidence#>>'{access,sectionId}'=proof->>'sectionId'
    AND association.evidence#>'{hierarchy,show,guids}' @> jsonb_build_array('tmdb://' || series."tmdbId"::text)
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(approval.selection#>'{scope,files}') f WHERE f->>'libraryKind'='tv' AND f->>'assetId'=association."assetId" AND f->'mediaIds' @> to_jsonb(association."mediaId"))
    AND candidate."identityEvidence"#>>'{source,releaseId}'=candidate."releaseId"
    AND EXISTS (SELECT 1 FROM "ReleaseCandidate" r WHERE r.id=candidate."releaseId" AND r."sourceEvidence" IS NOT NULL AND r."encryptedSource" IS NOT NULL), false)
  THEN RAISE EXCEPTION 'Managed batch requires actual current episode approval'; END IF;
  FOR captured IN SELECT value FROM jsonb_array_elements(proof->'targets') LOOP
    IF captured->>'mediaId' <= previous_id THEN RAISE EXCEPTION 'Managed episode coverage must be distinct and sorted'; END IF;
    previous_id := captured->>'mediaId';
    SELECT * INTO STRICT leaf FROM "MediaItem" WHERE id=previous_id;
    SELECT * INTO STRICT target FROM "MediaIntent" WHERE "mediaId"=leaf.id AND edition='default';
    SELECT item INTO STRICT selected FROM jsonb_array_elements(approval.selection#>'{scope,media}') item WHERE item->>'mediaId'=leaf.id;
    IF NOT COALESCE(leaf.id=ANY(candidate."mediaIds") AND leaf.kind='episode' AND leaf."catalogState"='ready'
      AND (leaf."parentId"=series.id OR EXISTS (SELECT 1 FROM "MediaItem" season WHERE season.id=leaf."parentId" AND season.kind='season' AND season."parentId"=series.id))
      AND selected->'monitored'='true'::jsonb
      AND media_library_profile_authorized_v1(selected->>'profileId',target,'series')
      AND target."profileId"=proof->>'profileId' AND target."desiredPresence" AND target.monitoring AND target."intentionallyRemovedAt" IS NULL
      AND target."editionRootId"=series.id AND target."automationEpoch"=candidate."recoveryEpoch"
      AND to_jsonb(target.generation)=captured->'generation' AND candidate.generations->leaf.id=captured->'generation'
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(candidate."identityEvidence"#>'{canonical,coordinates,episodes}') e WHERE e->>'mediaId'=leaf.id),false)
    THEN RAISE EXCEPTION 'Managed batch lost approved coverage or current policy'; END IF;
  END LOOP;
END;
$$;

CREATE FUNCTION media_series_pack_approved_profile_v1(
  approval jsonb, receipt "MediaHandoffReceipt", profile_id text
) RETURNS boolean LANGUAGE plpgsql STABLE AS $$
DECLARE selected jsonb; root_target "MediaIntent"; leaf_target "MediaIntent"; captured jsonb;
BEGIN
  IF approval->>'schemaVersion'='2' THEN
    SELECT value INTO STRICT selected FROM jsonb_array_elements(receipt.selection#>'{scope,media}')
      WHERE value->>'mediaId'=approval->>'seriesId';
    SELECT * INTO STRICT root_target FROM "MediaIntent" WHERE "mediaId"=approval->>'seriesId' AND edition='default';
    IF NOT COALESCE(selected->'monitored'='true'::jsonb
      AND receipt.selection#>'{scope,targets}' @> jsonb_build_array(jsonb_build_object(
        'mediaId',root_target."mediaId",'edition','default'))
      AND receipt.selection#>'{scope,request,seriesMonitoring}' @> jsonb_build_array(jsonb_build_object(
        'schemaVersion',1,'seriesId',root_target."mediaId",'includeFutureEpisodes',true,
        'includeSpecials',approval->'includeSpecials'))
      AND root_target."libraryMonitoring" AND root_target."desiredPresence" AND root_target.monitoring
      AND root_target."intentionallyRemovedAt" IS NULL AND root_target."automationEpoch"=receipt."recoveryEpoch"
      AND media_library_profile_authorized_v1(selected->>'profileId',root_target,'series'),false)
    THEN RETURN false; END IF;
  END IF;
  FOR captured IN SELECT value FROM jsonb_array_elements(approval->'targets') LOOP
    SELECT * INTO STRICT leaf_target FROM "MediaIntent" WHERE "mediaId"=captured->>'mediaId' AND edition='default';
    IF leaf_target."profileId" IS DISTINCT FROM profile_id THEN RETURN false; END IF;
    IF approval->>'schemaVersion'='2' THEN
      IF NOT COALESCE(leaf_target."libraryMonitoring" AND (profile_id=root_target."profileId"
        OR media_library_profile_authorized_v1(selected->>'profileId',leaf_target,'series',
          root_target."mediaId",receipt.id)),false)
      THEN RETURN false; END IF;
    ELSE
      SELECT value INTO STRICT selected FROM jsonb_array_elements(receipt.selection#>'{scope,media}')
        WHERE value->>'mediaId'=leaf_target."mediaId";
      IF NOT COALESCE(selected->'monitored'='true'::jsonb
        AND media_library_profile_authorized_v1(selected->>'profileId',leaf_target,'series'),false)
      THEN RETURN false; END IF;
    END IF;
  END LOOP;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION media_series_pack_current_policy_v1(p_attempt "AcquisitionAttempt") RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_parent "Operation"; v_value jsonb; v_profile "QualityProfile"; v_management jsonb; v_approval jsonb;
  v_receipt "MediaHandoffReceipt"; v_plan "MediaHandoffPlan"; v_actor "MediaUser"; v_association "PlexAssociationEvidence";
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
  IF p_attempt."identityEvidence"->>'schemaVersion'<>'4' THEN RETURN; END IF;
  v_management:=p_attempt."identityEvidence"->'management';
  FOR v_approval IN SELECT item FROM jsonb_array_elements(CASE WHEN v_management->>'schemaVersion'='3' THEN v_management->'approvals' ELSE jsonb_build_array(v_management) END) item LOOP
    SELECT r.* INTO STRICT v_receipt FROM "MediaHandoffReceipt" r WHERE r.id=v_approval->>'receiptId' FOR SHARE;
    SELECT p.* INTO STRICT v_plan FROM "MediaHandoffPlan" p WHERE p.id=v_receipt."planId" FOR SHARE;
    SELECT u.* INTO STRICT v_actor FROM "MediaUser" u WHERE u.id=v_receipt."actorId" FOR SHARE;
    SELECT e.* INTO STRICT v_association FROM "PlexAssociationEvidence" e WHERE e.id=v_approval#>>'{association,evidenceId}' FOR SHARE;
    IF NOT COALESCE(v_actor.role='owner' AND NOT v_actor.restricted AND v_actor.id=v_approval->>'actorId'
      AND v_receipt."planId"=v_approval->>'planId' AND v_receipt."planHash"=v_approval->>'planHash'
      AND v_plan.state='applied' AND v_plan."planHash"=v_receipt."planHash" AND v_receipt."recoveryEpoch"=p_attempt."recoveryEpoch"
      AND v_approval->>'profileId'=v_profile.id AND (v_approval->>'profileVersionAtCapture')::integer=v_profile.version
      AND v_approval->>'seriesId'=v_value->>'seriesId'
      AND v_association."associationHash"=v_approval#>>'{association,associationHash}'
      AND v_association.evidence->>'kind'='episode' AND v_association.evidence->>'editionRootId'=v_value->>'seriesId'
      AND v_association.evidence#>>'{access,serverMachineId}'=v_approval->>'serverMachineId'
      AND v_association.evidence#>>'{access,sectionId}'=v_approval->>'sectionId'
      AND media_series_pack_approved_profile_v1(v_approval,v_receipt,v_profile.id),false)
    THEN RAISE EXCEPTION 'Series pack publication actual approving owner, household policy or association changed'; END IF;
    SELECT t.* INTO v_target FROM "MediaIntent" t WHERE t."mediaId"=v_value->>'seriesId' AND t.edition='default' FOR SHARE;
    IF FOUND AND (v_target.generation>0 AND (NOT v_target."desiredPresence" OR NOT v_target.monitoring
      OR v_target."intentionallyRemovedAt" IS NOT NULL OR v_target."automationEpoch"<>p_attempt."recoveryEpoch"))
    THEN RAISE EXCEPTION 'Series pack publication original root management policy changed'; END IF;
  END LOOP;
END;
$$;
