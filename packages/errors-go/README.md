# errors-go

Shared first-party Go Errors client targeting the Sentry-envelope protocol at
`https://logging.sjer.red` and in-cluster `errors-ingest`.

`Send` reports an `Event`: the error's type and message, its whole cause chain,
the stack from `CaptureStack`, the environment, the release and the caller's
tags. Credentials are removed from every text and tag, and text is cut to 8 KiB.
Never pass request bodies, headers or user details as tags. `SendMessage` reports
a failure that has no error value. The tests read the cases in
`packages/bugsink-config/contracts/scrub-cases.json`, which every language's
client must pass.

Used by `packages/homelab/images/velero-plugin`.
