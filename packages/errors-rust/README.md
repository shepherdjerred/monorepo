# errors-rust

Shared first-party Errors client crate targeting the Sentry-envelope protocol at
`https://logging.sjer.red` and in-cluster `errors-ingest`.

- Base crate: strict DSN parser (`ParsedDsn`), canonical `ERRORS_DSN` (with
  `BUGSINK_DSN` fallback) env resolution, and Sentry envelope formatting.
- `sentry-sdk` feature: shared privacy-scrubbing `before_send` policy and
  `start_server_reporting(service_label)` helper used by Rust services.
