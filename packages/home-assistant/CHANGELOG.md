# Changelog

All notable changes to this package are documented in this file.

## [0.1.3](https://github.com/shepherdjerred/monorepo/compare/home-assistant-v0.1.2...home-assistant-v0.1.3) (2027-01-02)


REST clients can now inspect available services and query the full logbook, with improved request reliability and Bun packaging.

- Added typed `getServices` REST support, including exported `HaServiceDomain` and `HaServiceInfo` schemas and types ([e6a0aa3](https://github.com/shepherdjerred/monorepo/commit/e6a0aa32c19a8a881c4b4ae30e8b7d91dbfe5883))
- `getLogbook` now accepts an omitted entity ID to retrieve the full logbook ([e6a0aa3](https://github.com/shepherdjerred/monorepo/commit/e6a0aa32c19a8a881c4b4ae30e8b7d91dbfe5883))
- Code-generation requests now time out after 30 seconds ([f7b174d](https://github.com/shepherdjerred/monorepo/commit/f7b174d3bba66147572aa7ebcff531b789826898))
- Bun consumers can import the package directly from its shipped source files ([e6a0aa3](https://github.com/shepherdjerred/monorepo/commit/e6a0aa32c19a8a881c4b4ae30e8b7d91dbfe5883))

## [0.1.2](https://github.com/shepherdjerred/monorepo/compare/home-assistant-v0.1.1...home-assistant-v0.1.2) (2026-12-27)

More controllable REST requests and clearer package documentation.

- REST client methods now accept and forward an optional `AbortSignal`, allowing consumers to cancel in-flight Home Assistant requests ([d68489b](https://github.com/shepherdjerred/monorepo/commit/d68489b84c8999a423e9d6364f322c88dde2d719))
- Exported `RequestOptions` documents the shared cancellation option, and the README now describes the additional REST reads and cancellation support ([d68489b](https://github.com/shepherdjerred/monorepo/commit/d68489b84c8999a423e9d6364f322c88dde2d719))

## [0.1.1](https://github.com/shepherdjerred/monorepo/compare/home-assistant-v0.1.0...home-assistant-v0.1.1) (2026-10-09)

New typed REST coverage and clearer WebSocket connection health for consumers.

- Added a schema-validated `getLogbook` REST method and exported `LogbookEntry` type ([3a1af73](https://github.com/shepherdjerred/monorepo/commit/3a1af73ea4b5fe0df2a47f798c1844ced1fef418))
- WebSocket clients now report `ready` only after subscriptions are restored, distinguish consumer handler failures with `handler-error`, and serialize reconnect attempts while retrying failed restorations ([3a1af73](https://github.com/shepherdjerred/monorepo/commit/3a1af73ea4b5fe0df2a47f798c1844ced1fef418))

## 0.1.0 (2026-09-07)


First public release of the typed Home Assistant REST and WebSocket client for Node.js and Bun.

- Publishes compiled ESM, TypeScript declarations, and the `ha-codegen` CLI for generating an instance-specific schema; package exports now resolve through `dist/` ([16c7c62](https://github.com/shepherdjerred/monorepo/commit/16c7c623e8fb8cfd03b3d1eec5168f0d0636b53d))
- Exposes schema-validated REST and WebSocket clients for reading states, calling services, subscribing to events, and generating typed entity/service/event access from a Home Assistant instance ([16c7c62](https://github.com/shepherdjerred/monorepo/commit/16c7c623e8fb8cfd03b3d1eec5168f0d0636b53d))
- Adds public reads for Home Assistant entity-registry entries and integration config-entry diagnostics, with runtime validation and exported schemas ([d1d171d](https://github.com/shepherdjerred/monorepo/commit/d1d171d12e2b79df04ad461ff7281c77601e1e66))
- Requires Node.js 24 or newer (or Bun) and ships the README, license, examples, demos, and changelog in the npm package ([16c7c62](https://github.com/shepherdjerred/monorepo/commit/16c7c623e8fb8cfd03b3d1eec5168f0d0636b53d))

## 0.1.0

- First public release of the typed Home Assistant REST and WebSocket client.
- Added the `ha-codegen` command for generating instance-specific schemas.
