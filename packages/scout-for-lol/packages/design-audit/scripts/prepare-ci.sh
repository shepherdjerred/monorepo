#!/usr/bin/env bash
set -euo pipefail

ci/scripts/bun-install.sh --frozen-lockfile \
  --filter '@shepherdjerred/monorepo' \
  --filter '@shepherdjerred/root-scripts' \
  --filter '@scout-for-lol/design-audit' \
  --filter '@scout-for-lol/frontend' \
  --filter '@scout-for-lol/docs-site' \
  --filter '@scout-for-lol/app' \
  --filter '@scout-for-lol/backend' \
  --filter 'scout-for-lol'

# Astro imports the Open Graph integration and design system build output.
# The audit runner boots the surfaces themselves.
bun x --no-install turbo run generate build \
  --filter '@scout-for-lol/frontend^...' \
  --filter '@scout-for-lol/docs-site^...' \
  --filter '@scout-for-lol/app^...' \
  --filter '@scout-for-lol/backend^...'
