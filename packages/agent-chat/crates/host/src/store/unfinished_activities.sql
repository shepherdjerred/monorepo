SELECT e.chat, e.body
FROM search_activity s
JOIN events e ON e.chat = s.chat AND e.seq = s.latest
WHERE json_extract(e.body, '$.item.kind') IN ('tool', 'agent', 'command')
  AND lower(coalesce(json_extract(e.body, '$.item.status'), '')) NOT IN (
      'completed', 'complete', 'done', 'success', 'succeeded', 'failed',
      'error', 'cancelled', 'canceled', 'stopped', 'terminated',
      'no longer listed', 'closed', 'unconfirmed'
  )
