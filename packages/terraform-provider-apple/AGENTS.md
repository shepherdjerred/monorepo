# Apple OpenTofu provider constraints

This standalone Go module implements the repository-owned OpenTofu provider for
Apple Developer Portal, App Store Connect, CloudKit, and Xcode Cloud, backed by
the `.mise.toml`-pinned `asc` CLI (`rorkai/App-Store-Connect-CLI`). It is not a
Bun package; `package.json` is a Turbo shim only.

- `internal/ascrunner` owns isolated `asc` subprocess execution, allowlisted
  environments, ephemeral `0600` `.p8` key handling, JSON decoding, and secret
  redaction.
- `internal/provider` owns Terraform Plugin Framework resources and data
  sources, strictly enforcing `auth_mode` (`api_key` vs `web_session`).
- Never log `.p8` private keys, Apple Account passwords, session cookies,
  CloudKit management tokens, or webhook/Xcode Cloud secrets.
- Always pass non-interactive flags (`ASC_BYPASS_KEYCHAIN=1`,
  `ASC_STRICT_AUTH=1` in `api_key` mode; `--no-prompt` in `web_session` mode) so
  the provider never hangs on a TTY prompt inside OpenTofu's gRPC plugin.
- Unit tests run completely offline against a compiled mock `asc` binary. Only
  run live Apple acceptance tests when explicitly authorized.

```bash
go build ./...
go test ./...
golangci-lint run ./...
```
