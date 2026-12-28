START TRANSACTION READ ONLY;
-- Preserve missing references as invalid rows. A custom XenForo attachment
-- path requires the pinned release's path resolver and must not pass as a
-- default-path attachment.
SELECT DISTINCT JSON_OBJECT(
  'path', CASE
    WHEN d.file_path IS NULL OR d.file_path = '0' OR d.file_path = '' THEN
      CONCAT('internal_data/attachments/', FLOOR(d.data_id / 1000), '/', d.data_id, '-', d.file_key, '.data')
    ELSE NULL
  END,
  'sizeBytes', d.file_size
)
FROM xf_attachment a
LEFT JOIN xf_attachment_data d ON d.data_id = a.data_id;
COMMIT;
