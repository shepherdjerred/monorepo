-- Older hosts left the last decision payload in chats after finishing a turn.
-- Match its most recent request, then inspect that request's first resolution.
-- Reused IDs cannot borrow an earlier answer or one from a subsequent turn.
SELECT c.id
FROM chats AS c
LEFT JOIN events AS request ON request.chat = c.id AND request.seq = (
    SELECT e.seq FROM events AS e
    WHERE e.chat = c.id AND json_extract(e.body, '$.type') = 'decision_requested'
    ORDER BY e.seq DESC LIMIT 1
)
LEFT JOIN events AS resolution ON resolution.chat = c.id AND resolution.seq = (
    SELECT e.seq FROM events AS e
    WHERE e.chat = c.id AND e.seq > request.seq
      AND json_extract(e.body, '$.type') IN (
          'decision_answered', 'decision_replied', 'decision_withdrawn',
          'turn_finished', 'interrupted', 'delivery_unconfirmed', 'turn_started'
      )
    ORDER BY e.seq LIMIT 1
)
WHERE c.pending_decision IS NOT NULL AND NOT coalesce(
    json_type(c.pending_decision, '$.id') = 'text'
    AND length(json_extract(c.pending_decision, '$.id')) > 0
    AND json_extract(request.body, '$.decision.id') = json_extract(c.pending_decision, '$.id')
    AND (
        json_extract(resolution.body, '$.type') IN ('turn_finished', 'interrupted')
        OR (
            json_extract(resolution.body, '$.type') IN (
                'decision_answered', 'decision_replied', 'decision_withdrawn'
            )
            AND json_extract(resolution.body, '$.decision_id') = json_extract(c.pending_decision, '$.id')
        )
    ),
    0
)
