-- A live task may continue after its conversational turn has ended.
SELECT DISTINCT c.id
FROM chats c
WHERE c.ready = 1
  AND (
    json_extract(c.status, '$.kind') IN ('running', 'waiting')
    OR json_array_length(c.queue) > 0
    OR EXISTS (SELECT 1 FROM operations WHERE chat = c.id)
    OR EXISTS (SELECT 1 FROM unfinished WHERE unfinished.chat = c.id)
  )
