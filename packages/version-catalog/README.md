# Version catalog

`catalog.json` owns upstream dependency and toolchain versions.
Use `parseVersionCatalog` to validate it and `versionCatalogMap` to resolve
values. PostgreSQL owns selected first-party releases and retained worker
routing. Image reuse reads original qualified artifacts from Delivery; it
does not infer deployment state from this catalog.

`image-registry.json` owns first-party Docker Hub repository names and
visibility. Its JSON Schema is the language-neutral contract; the
`image-registry` export validates that contract and exposes
`firstPartyImage(name)` and `firstPartyImageRepository(name)`. Unknown names
throw before a publisher can create a repository with unintended visibility.
Public compiler products are explicit entries. Application, infrastructure,
and CI images have private visibility.

The homelab Docker Hub OpenTofu stack consumes the same registry manifest
through its synthesized configuration, so a registry change also needs
`bun run --cwd packages/homelab-cdktn synth`.
Adding an image requires a registry entry before provisioning or publishing;
adding a registry entry does not activate a workload or resume a paused
publisher. Historical immutable catalog snapshots remain parseable; the active
catalog contains no first-party deployment image values.

## Adding a Delivery component

`component: true` makes an upstream entry a Delivery component, and every main
pipeline's `delivery-publish` acquires it. The Delivery server reviews each
acquisition against the copy of this catalog bundled into its own image. A
server built before the entry existed refuses it, and that refusal fails
`delivery-publish`, including the publication of the Delivery image that
would know the entry. Add a component in two pull requests:

1. Add the entry with `"component": "staged"`. The server reviews staged
   entries (`reviewedComponentEntries`); pipelines skip them
   (`componentEntries`), and no catalog-document service needs to declare
   one yet.
2. Once the Delivery API is live on a revision that contains the staged
   entry, flip it to `true` and declare it on the acquiring service in
   `packages/ops-model/catalog-document.json`, together with the recipe that
   binds it.

A version bump of an existing component needs neither step: the server
reviews the registry, repository and URI, not the pinned version.

Run checks from the repository root:

```sh
bunx turbo run build typecheck test lint --filter=@shepherdjerred/version-catalog
```
