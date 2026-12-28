BEGIN READ ONLY;
SELECT json_build_object(
  'path', "storageKey",
  'sizeBytes', "sizeBytes",
  'sha256', "sha256"
)
FROM "Attachment"
WHERE status = 'committed'
ORDER BY "storageKey";
COMMIT;
