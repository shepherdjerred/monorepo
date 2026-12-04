-- Inspect the same committed snapshot for all of the upgrade conditions.
SELECT json_extract(c.status, '$.kind') = 'idle'
   AND c.resume IS NOT NULL
   AND coalesce(json_extract(c.session_caps, '$.resumable'), 0)
   AND NOT EXISTS (SELECT 1 FROM busy WHERE busy.id = c.id)
   -- A newly opened Claude session is not durable until a turn is committed.
   AND (c.provider != 'claude' OR EXISTS (
       SELECT 1 FROM events
       WHERE chat = c.id AND json_extract(body, '$.type') = 'turn_finished'
   ))
FROM chats c WHERE c.id = ?1 AND c.ready = 1
