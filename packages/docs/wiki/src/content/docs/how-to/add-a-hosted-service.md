---
title: Add a hosted service
description: Scaffold a first-party Hub module, console, web service, or worker in its prepared state, then activate it so Delivery deploys it.
---

A hosted service lands in two changes: one that prepares it and deploys
nothing, and one that activates it.
[Why a hosted service is a construct, a policy test and a checklist](/explanation/homelab/hosted-service-model/)
explains the split.

## Prepare the service

:::caution
If the image is `visibility: "private"`, pre-provision its Docker Hub
repository in a separate PR before adding its build target. Add the entry to
[`image-registry.json`](https://github.com/shepherdjerred/monorepo/blob/main/packages/version-catalog/src/image-registry.json)
and `pendingPrivateImages` in `scripts/checks/service-registration-exemptions.json`,
run `bun run --cwd packages/homelab-cdktn synth`, merge, and wait for
`tofu-dockerhub/prod` to create the private repository. Pushing a new image
before `tofu-dockerhub/prod` applies auto-creates a public repository and fails
the visibility check. The scaffolder reuses that `image-registry.json` entry
and clears `pendingPrivateImages`.
:::

1. Preview the scaffold plan in Hub at `https://hub.tailnet-1a49.ts.net/services/new`
   (or with `--dry-run`), then run the scaffolder from the repository root:

   ```bash
   toolkit service new --name notes --kind web --port 7400 --host notes
   # Equivalent direct script invocation:
   bun scripts/misc/new-service.ts --name notes --kind web --port 7400 --host notes
   ```

   | Flag        | Value                                                                    |
   | ----------- | ------------------------------------------------------------------------ |
   | `--name`    | Kebab-case. Names the package, image, chart, namespace, and Application  |
   | `--kind`    | `module` (Hub module), `console`, `web`, or `worker`                     |
   | `--runtime` | `bun` (default) or `rust` (`web`, `worker`, or `console` client + Axum)  |
   | `--port`    | Listening port, or a worker's health port (`1024` to `55535`)            |
   | `--host`    | Tailnet hostname. Required for `web`/`console`, refused for `worker`     |
   | `--title`   | Catalog title. Defaults to the name in sentence case                     |
   | `--console` | Legacy alias for `--kind console` when calling `new-service.ts` directly |

   The scaffolder writes the package, chart, Argo Application, and registrations
   (including `docker-bake.json`, `packages/README.md`, and platform convention
   registries), synthesizes `@homelab/cdktn`, runs `generate:catalog`, and
   checks registration completeness.

   For an operator console (`--kind console`), the package receives the
   [console stack](/reference/console-stack/): `@shepherdjerred/console-server`
   (with `/healthz`, `/readyz`, `/metrics`, tRPC, Errors, and OTel `NodeSDK`),
   Prisma on PostgreSQL, `@shepherdjerred/console-client`, `ConsoleShell`, and
   `catalog:` dependency pins.

2. Build the service. Keep `/healthz`, `/readyz`, and `/metrics` answering, or
   update the probe paths in
   `packages/homelab/src/cdk8s/src/resources/<name>/index.ts` and
   [`smoke-app-in-image.ts`](https://github.com/shepherdjerred/monorepo/blob/main/ci/scripts/images/smoke-app-in-image.ts)
   together. Add every workspace dependency to both `COPY` lists in the
   Dockerfile, and every network dependency as an egress rule in the chart.

3. Verify locally, then open the pull request:

   ```bash
   bunx turbo run build typecheck test lint \
     --filter=@shepherdjerred/notes --filter=@homelab/cdk8s \
     --filter=@homelab/cdktn --filter=@shepherdjerred/root-scripts \
     --filter=@shepherdjerred/ops-model
   bun run check-service-registration
   bun run check-platform-conventions
   docker build --target smoke -f packages/notes/Dockerfile .
   ```

4. Merge. On `main`, Woodpecker runs `catalog-reconcile` automatically before
   building images and charts, registering the new service in Delivery's
   catalog and publishing its first image and prepared chart. (If an operator
   override is ever needed, run `toolkit deploy catalog reconcile --machine`.)

:::note
`bun run check-service-registration` and `toolkit check conventions` print
actionable checklists for any missing registration or platform convention.
:::

## Activate the service

Activate only after the image has a published build. Replace `notes` with the
service's name throughout.

1. Add the secrets the workload reads as required 1Password fields (no
   `optional: true` refs). Follow the secrets rules in
   [`packages/homelab/AGENTS.md`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/AGENTS.md)
   and verify with `bun run --cwd packages/homelab/src/cdk8s check:1password`.

2. Run the mechanical activator from the repository root to flip
   `<NAME>_ACTIVE = true`, register the Delivery environment and ordinary
   registration, add the `platform-model.json` tailnet service entry, clear
   `chartsWithoutRecipe`, insert prerequisite catalog edges, bump changed
   `registrations/v2` revisions, and name the file the image starts in
   [`trace-entry-points.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/fleet-policy/trace-entry-points.ts):

   ```bash
   toolkit service activate notes
   ```

   If the service has more than one container that exports traces, or its
   container names its own command, add those entries by hand. The
   `@homelab/cdk8s` test fails with the exact line to add.

3. Verify the generated activation diff:

   ```bash
   bunx turbo run test --filter=@homelab/cdk8s --filter=homelab \
     --filter=@shepherdjerred/ops-model --filter=@shepherdjerred/toolkit \
     --filter=@shepherdjerred/root-scripts
   bun run check-service-registration
   bun run check-platform-conventions
   ```

4. Merge. `main`'s `catalog-reconcile` step registers the active environment,
   rebinds `argocd/prod` onto the updated RBAC revision, and deploys
   `notes/prod`.

5. Verify deployment acceptance and live health:

   ```bash
   toolkit deploy selected notes/prod --json
   ```

   Confirm the ArgoCD Application is healthy and the service answers on its
   tailnet host (and check live readiness in Hub at `/services/notes`).

:::caution
Do not flip the activation gate without the catalog update. Synthesis refuses
an Application that the catalog does not name.
:::

## Related

- [Why a hosted service is a construct, a policy test and a checklist](/explanation/homelab/hosted-service-model/)
- [Console stack reference](/reference/console-stack/)
- [Cut a homelab release](/how-to/cut-a-homelab-release/)
- [Delivery model reference](/reference/delivery-model/)
