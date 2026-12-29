# ha-custom-components

Pre-baked Home Assistant custom components and frontend plugins image.

At CI image-build time, `build.sh` downloads every component listed in `components.json`, verifies its pinned SHA-256 checksum, extracts the release archive, applies checked-in patches from `packages/homelab/src/cdk8s/patches/`, pre-compresses frontend `.js` bundles, and writes `.installed_version` markers under `/components`.

At pod startup, a single offline `readOnlyRootFilesystem: true` init container runs `sync-components.sh` to copy `/components/*` onto the Home Assistant `/config` PVC and prune any undeclared or retired HACS artifacts.
