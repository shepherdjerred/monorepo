-- Clear legacy needsAction flags on merged rows falsely marked ambiguous when
-- the main proof scan counted merge-train branch pushes against its page limit.
-- This runs on every start: current workers write a different reason, so a
-- genuine page-limit verdict stays flagged.
UPDATE merge_batches
SET snapshot = jsonb_set(snapshot, '{needsAction}', 'false'::jsonb)
WHERE state = 'merged'
  AND snapshot->'mainPipeline'->>'status' = 'ambiguous'
  AND snapshot->'mainPipeline'->>'reason' = 'Main push history exceeds the proof scan limit. Inspect Woodpecker directly.'
  AND (snapshot->>'needsAction')::boolean IS TRUE;

UPDATE merge_trains
SET snapshot = jsonb_set(snapshot, '{needsAction}', 'false'::jsonb)
WHERE state = 'merged'
  AND snapshot->'mainPipeline'->>'status' = 'ambiguous'
  AND snapshot->'mainPipeline'->>'reason' = 'Main push history exceeds the proof scan limit. Inspect Woodpecker directly.'
  AND (snapshot->>'needsAction')::boolean IS TRUE;
