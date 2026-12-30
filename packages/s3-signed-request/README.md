# `@shepherdjerred/s3-signed-request`

Minimal AWS Signature V4 S3 request signer for `GET`, `HEAD`, and `PUT`
requests returning standard Fetch `Request` objects.

## Exports

- `createSignedS3Request(config, input)` — signs an S3 request using
  `AWS4-HMAC-SHA256` with path-style or virtual-hosted-style URLs and optional
  session tokens.

## Commands

```bash
bun run build
bun run typecheck
bun run test
bun run lint
```
