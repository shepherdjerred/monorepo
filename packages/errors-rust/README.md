# errors-rust

Shared first-party Errors client crate targeting the Sentry-envelope protocol at
`https://logging.sjer.red` and in-cluster `errors-ingest`.

- Base crate: strict DSN parser (`ParsedDsn`), canonical `ERRORS_DSN` (with
  `BUGSINK_DSN` fallback) env resolution, and Sentry envelope formatting. Scout
  desktop and the Glitter Boys launcher use only this, and keep their own
  stricter redaction because they run on other people's machines.
- `sentry-sdk` feature: `start_server_reporting(service_label)` for Rust services
  and the `before_send` policy they share.

Service events keep the message, cause chain, stack, tags, contexts and
breadcrumbs, and gain a `service` tag. `scrub` removes credentials. Request
bodies and headers, frame locals and every user field except the ID are never
sent. Text is cut to 8 KiB. The tests read the cases in
`packages/bugsink-config/contracts/scrub-cases.json`, which every language's
client must pass.
