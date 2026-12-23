-- Clear legacy needsAction flags on merged rows whose intermediate main push
-- was superseded by a subsequent main push (AI-2042).
UPDATE merge_batches
SET snapshot = jsonb_set(snapshot, '{needsAction}', 'false'::jsonb)
WHERE state = 'merged'
  AND snapshot->'mainPipeline'->>'status' = 'superseded'
  AND (snapshot->>'needsAction')::boolean IS TRUE;

UPDATE merge_trains
SET snapshot = jsonb_set(snapshot, '{needsAction}', 'false'::jsonb)
WHERE state = 'merged'
  AND snapshot->'mainPipeline'->>'status' = 'superseded'
  AND (snapshot->>'needsAction')::boolean IS TRUE;
