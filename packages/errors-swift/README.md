# errors-swift

Lightweight first-party Swift Errors client targeting the Sentry-envelope
protocol at `https://logging.sjer.red`.

`report(operation:error:tags:)` sends the error's type and message, its whole
chain of underlying errors, the environment, the release and the caller's tags.
Swift errors carry no stack, so an event has none, and Errors groups by service,
operation and error type. `ErrorScrubber` removes credentials and cuts text to
8 KiB. An `NSError` sends its description and code but not its user info, which
can hold a response body. Never pass request bodies, headers or user details as
tags.

The tests read the cases in
`packages/bugsink-config/contracts/scrub-cases.json`, which every language's
client must pass:

```bash
swift test --package-path packages/errors-swift
```

Shared by `tasknotes-macos` and `macos-machine-vitals`.
