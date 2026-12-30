# Glamer 2026 EOY Wrapped

Standalone static site generator for the 2026 Glitter Boys Year-in-Review, hosted at `https://glitter-boys.com/wrapped/2026/`.

Archived under `sandbox/archive/` so it stays out of CI, linting, formatting, and Bun workspaces.

## Contents

- `scripts/` — Data extraction, queue/duo/crazy-game stat computation, Gemini/Riot asset fetchers, and the static HTML site builder (`scripts/build-site.ts`).
- `data/` — Curated 2026 computed stats, queue splits, duo matrix, crazy games, LLM roasts (`insights-v2/`), blind AI profiles (`profiles/`), yearbook awards, and Pokémon matches.

## Rebuild & Deploy

Static artwork (`site/assets/`, ~27 MB) is stored in SeaweedFS under `s3://glitter-boys/wrapped/2026/assets/` rather than committed to Git.

```bash
# 1. Pull artwork from SeaweedFS (if rebuilding on a fresh checkout)
scripts/onepassword/with-service-account.sh op run \
  --env-file=packages/glitter-boys-launcher/publication.env -- sh -c '
export AWS_ACCESS_KEY_ID="$SEAWEEDFS_SITES_ACCESS_KEY_ID"
export AWS_SECRET_ACCESS_KEY="$SEAWEEDFS_SITES_SECRET_ACCESS_KEY"
export AWS_DEFAULT_REGION="us-east-1"
export AWS_REQUEST_CHECKSUM_CALCULATION="WHEN_REQUIRED"
export AWS_RESPONSE_CHECKSUM_VALIDATION="WHEN_REQUIRED"
aws --endpoint-url https://seaweedfs-s3.tailnet-1a49.ts.net s3 sync \
  s3://glitter-boys/wrapped/2026/assets/ sandbox/archive/glamer-eoy-2026/site/assets/
'

# 2. Build all 39 HTML pages into sandbox/archive/glamer-eoy-2026/site/
bun run sandbox/archive/glamer-eoy-2026/scripts/build-site.ts

# 3. Sync built HTML/CSS/JS back to glitter-boys.com/wrapped/2026/
scripts/onepassword/with-service-account.sh op run \
  --env-file=packages/glitter-boys-launcher/publication.env -- sh -c '
export AWS_ACCESS_KEY_ID="$SEAWEEDFS_SITES_ACCESS_KEY_ID"
export AWS_SECRET_ACCESS_KEY="$SEAWEEDFS_SITES_SECRET_ACCESS_KEY"
export AWS_DEFAULT_REGION="us-east-1"
export AWS_REQUEST_CHECKSUM_CALCULATION="WHEN_REQUIRED"
export AWS_RESPONSE_CHECKSUM_VALIDATION="WHEN_REQUIRED"
aws --endpoint-url https://seaweedfs-s3.tailnet-1a49.ts.net s3 sync \
  sandbox/archive/glamer-eoy-2026/site/ s3://glitter-boys/wrapped/2026/ \
  --exclude "assets/*" --cache-control "public, max-age=300" --delete
'
```
