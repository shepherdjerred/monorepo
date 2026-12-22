-- Wave 2C-1: Drop Native* recovery, archive, compensation, quarantine, and Plex proof batch
-- tables and their now-unused PL/pgSQL functions.

DROP TABLE IF EXISTS
  "NativePlexProofBatch",
  "NativePublicationCompensationContinuation",
  "NativeArchiveCleanupContinuation",
  "NativeQuarantineContinuation",
  "NativeRecoveryReceipt",
  "NativeRecoveryObservation",
  "NativeRecoveryPlan"
CASCADE;

DROP FUNCTION IF EXISTS public."media_series_pack_native_before_v1"(jsonb, integer) CASCADE;
DROP FUNCTION IF EXISTS public."media_series_pack_native_current_bindings_v1"(jsonb) CASCADE;
DROP FUNCTION IF EXISTS public."media_series_pack_native_begin_v1"(text) CASCADE;
DROP FUNCTION IF EXISTS public."media_series_pack_native_scope_current_v1"(jsonb, jsonb, boolean) CASCADE;
DROP FUNCTION IF EXISTS public."media_series_pack_native_after_v1"(jsonb, jsonb) CASCADE;
DROP FUNCTION IF EXISTS public."media_series_pack_native_live_v1"(jsonb, jsonb, boolean) CASCADE;
DROP FUNCTION IF EXISTS public."media_series_pack_native_storage_original_v1"(jsonb, text) CASCADE;
DROP FUNCTION IF EXISTS public."media_series_pack_native_projection_v1"(jsonb) CASCADE;
DROP FUNCTION IF EXISTS public."media_series_pack_native_original_v1"(jsonb) CASCADE;
DROP FUNCTION IF EXISTS public."media_series_pack_native_files_v1"(jsonb, jsonb, jsonb) CASCADE;
DROP FUNCTION IF EXISTS public."media_series_pack_native_network_identity_v1"(jsonb) CASCADE;
DROP FUNCTION IF EXISTS public."media_series_pack_native_batch_v1"(jsonb, "NativeRecoveryPlan") CASCADE;
DROP FUNCTION IF EXISTS public."media_series_pack_native_authority_v1"("NativePublicationCompensationContinuation", boolean) CASCADE;
DROP FUNCTION IF EXISTS public."media_series_pack_native_header_v1"("NativePublicationCompensationContinuation") CASCADE;
DROP FUNCTION IF EXISTS public."media_series_pack_native_publication_command_v1"("NativePublicationCompensationContinuation") CASCADE;
DROP FUNCTION IF EXISTS public."media_series_pack_native_serving_rows_v1"("NativePublicationCompensationContinuation", jsonb, boolean) CASCADE;
DROP FUNCTION IF EXISTS public."media_series_pack_native_released_v1"(text) CASCADE;
DROP FUNCTION IF EXISTS public."media_series_pack_native_retry_v1"("NativePublicationCompensationContinuation", "NativePublicationCompensationContinuation", text) CASCADE;
