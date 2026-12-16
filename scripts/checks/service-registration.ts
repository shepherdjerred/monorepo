#!/usr/bin/env bun
/**
 * Service registration completeness.
 *
 * A hosted first-party service is registered in about a dozen places outside
 * its own package. The service catalog
 * (`packages/ops-model/catalog-document.json`) is the registry of record;
 * this check walks every catalog service that ships a first-party image or
 * chart and asserts each of the other places agrees:
 *
 * - image: `image-registry.json`, a build target in
 *   `packages/ops-model/src/image-targets.json`, a generated Bake target, and a
 *   smoke stage (plus an in-image smoke command for application images);
 * - chart: `packages/homelab/src/cdk8s/helm/<chart>/Chart.yaml` and a Delivery
 *   recipe that deploys it;
 * - environments: `packages/delivery/registrations/v2/<env>/recipe.json`;
 * - Delivery delegations: `legacy.deliveryDelegations` equals the reviewed
 *   policy in `packages/homelab/src/delivery-target-policy.ts`. That policy
 *   derives from this checkout's catalog plus its pending delegations, so
 *   here the comparison holds each pending delegation to its exemption; for
 *   another root it compares that root's catalog with this checkout's policy;
 * - the owning package is a root workspace.
 *
 * On failure it prints the missing items as a checklist. Real, reviewed gaps
 * are named in `service-registration-exemptions.json`, each with its reason;
 * an exemption that no longer applies fails the check:
 *
 * - `imagesBuiltOutsideBake`: first-party images built by the CI-image
 *   pipeline (`ci/scripts/images/build-ci-image.ts`), not by the application
 *   bake. They are registered in `image-registry.json` only.
 * - `chartsWithoutRecipe`: first-party charts no Delivery recipe deploys, such
 *   as a prepared service's inactive chart.
 * - `policyOnlyDelegations`: Applications the reviewed Delivery policy names
 *   that the catalog's `legacy.deliveryDelegations` does not.
 *
 * Every input is read from the given root except the Delivery policy and the
 * environment renames, which are this checkout's modules.
 */
import { imageRepository } from "../../packages/ops-model/src/delivery-catalog/ops-view.ts";
import { DEFAULT_BAKE_PATH } from "../../ci/scripts/images/bake/config.ts";
import {
  collectImmutableRevisionFindings,
  resolveImmutableRevisionBase as computeImmutableRevisionBase,
} from "../lib/delivery/immutable-revisions.ts";
import { catalogDocumentFindings } from "./service-registration/catalog-document.ts";
import {
  CATALOG,
  DELIVERY_POLICY,
  EXEMPTIONS,
  HELM_ROOT,
  IMAGE_REGISTRY,
  IMAGE_TARGETS,
  RECIPE_ROOT,
  REPOSITORY_ROOT,
  SMOKE_COMMANDS,
  loadRegistrationInputs,
  type CatalogService,
  type Finding,
  type RegistrationInputs,
} from "./service-registration/inputs.ts";
import { privateImageProvisioningFindings } from "./service-registration-private-images.ts";

export function resolveImmutableRevisionBase(
  root: string = REPOSITORY_ROOT,
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): string | undefined {
  return computeImmutableRevisionBase(root, env);
}

export function immutableRevisionFindings(
  options: {
    root?: string;
    env?: Readonly<Record<string, string | undefined>>;
  } = {},
): Promise<Finding[]> {
  return collectImmutableRevisionFindings({
    root: options.root ?? REPOSITORY_ROOT,
    env: options.env ?? Bun.env,
  });
}

function imageFindings(
  s: CatalogService,
  inputs: RegistrationInputs,
): Finding[] {
  const findings: Finding[] = [];
  const missing = (item: string) => findings.push({ subject: s.id, item });
  for (const img of s.images) {
    if (!inputs.registryImages.has(imageRepository(img)))
      missing(`image:${img}: add it to ${IMAGE_REGISTRY}`);
    if (img in inputs.exemptions.imagesBuiltOutsideBake) continue;
    const app = inputs.applicationTargets.has(img);
    if (!app && !inputs.infrastructureTargets.has(img))
      missing(
        `image:${img}: register it in ${IMAGE_TARGETS} (applications or infrastructure)`,
      );
    const target = inputs.bakeTargets.get(img);
    if (target === undefined) {
      missing(`image:${img}: add target "${img}" to ${DEFAULT_BAKE_PATH}`);
      continue;
    }
    if (!target.hasSmokeStage)
      missing(`image:${img}: add a \`smoke\` stage to ${target.dockerfile}`);
    if (app && !inputs.smokeCommands.has(img))
      missing(
        `image:${img}: add an in-image smoke command to ${SMOKE_COMMANDS}`,
      );
  }
  return findings;
}

function serviceFindings(
  s: CatalogService,
  inputs: RegistrationInputs,
): Finding[] {
  const findings = imageFindings(s, inputs);
  const missing = (item: string) => findings.push({ subject: s.id, item });
  for (const ch of s.charts) {
    if (!inputs.helmCharts.has(ch))
      missing(`chart:${ch}: add ${HELM_ROOT}/${ch}/Chart.yaml`);
    if (
      !inputs.recipeCharts.has(ch) &&
      !(ch in inputs.exemptions.chartsWithoutRecipe)
    )
      missing(
        `chart:${ch}: no recipe under ${RECIPE_ROOT} deploys it; register an environment and run \`bun run --cwd packages/homelab/src/cdk8s generate:catalog\``,
      );
  }
  for (const env of inputs.environments)
    if (env.startsWith(`${s.id}/`) && !inputs.recipeEnvironments.has(env))
      missing(
        `environment ${env}: add ${RECIPE_ROOT}/${env}/recipe.json (\`generate:catalog\`)`,
      );
  if (
    s.package !== undefined &&
    !inputs.workspaces.has(`packages/${s.package}`)
  )
    missing(
      `package ${s.package}: add packages/${s.package} to the root package.json workspaces`,
    );
  return findings;
}

function delegationFindings(inputs: RegistrationInputs): Finding[] {
  const findings: Finding[] = [];
  const catalog = (item: string) => findings.push({ subject: "catalog", item });
  const envs = new Set(inputs.environments);
  for (const [app, env] of Object.entries(inputs.deliveryDelegations)) {
    const current = inputs.catalogEnvironmentOf(env);
    if (!envs.has(current))
      catalog(`delegation ${app}: ${current} is not a catalog environment`);
    const policy = inputs.policyDelegations[app];
    if (policy === undefined)
      catalog(`delegation ${app}: add it to ${DELIVERY_POLICY} as ${env}`);
    else if (policy !== env)
      catalog(
        `delegation ${app}: ${CATALOG} says ${env} but ${DELIVERY_POLICY} says ${policy}`,
      );
  }
  for (const [app, env] of Object.entries(inputs.policyDelegations))
    if (
      inputs.deliveryDelegations[app] === undefined &&
      !(app in inputs.exemptions.policyOnlyDelegations)
    )
      catalog(
        `delegation ${app}: add it to legacy.deliveryDelegations in ${CATALOG} as ${env}`,
      );
  return findings;
}

function pendingPrivateStaleReason(
  img: string,
  inputs: RegistrationInputs,
  catalogImages: ReadonlySet<string>,
): string | undefined {
  if (!inputs.registryImages.has(img)) return `not in ${IMAGE_REGISTRY}`;
  if (
    inputs.privateRegistryImages !== undefined &&
    !inputs.privateRegistryImages.has(img)
  )
    return `not marked visibility "private" in ${IMAGE_REGISTRY}`;
  const claimed =
    catalogImages.has(img) ||
    inputs.applicationTargets.has(img) ||
    inputs.infrastructureTargets.has(img);
  return claimed
    ? "claimed by a catalog service or build target now"
    : undefined;
}

/** An exemption that names nothing real hides the next gap; fail on it. */
function staleExemptionFindings(inputs: RegistrationInputs): Finding[] {
  const findings: Finding[] = [];
  const stale = (table: string, key: string, why: string) => {
    findings.push({
      subject: "exemptions",
      item: `${table}["${key}"]: ${why}; delete the exemption from ${EXEMPTIONS}`,
    });
  };
  const images = new Set(inputs.services.flatMap((s) => s.images));
  const charts = new Set(inputs.services.flatMap((s) => s.charts));
  const { exemptions } = inputs;
  for (const img of Object.keys(exemptions.imagesBuiltOutsideBake)) {
    if (!images.has(img))
      stale("imagesBuiltOutsideBake", img, "not a first-party catalog image");
    else if (inputs.bakeTargets.has(img))
      stale("imagesBuiltOutsideBake", img, "it has a bake target now");
  }
  for (const img of Object.keys(exemptions.pendingPrivateImages)) {
    const why = pendingPrivateStaleReason(img, inputs, images);
    if (why !== undefined) stale("pendingPrivateImages", img, why);
  }
  for (const ch of Object.keys(exemptions.chartsWithoutRecipe)) {
    if (!charts.has(ch))
      stale("chartsWithoutRecipe", ch, "not a first-party catalog chart");
    else if (inputs.recipeCharts.has(ch))
      stale("chartsWithoutRecipe", ch, "a recipe deploys it now");
  }
  for (const app of Object.keys(exemptions.policyOnlyDelegations)) {
    if (inputs.policyDelegations[app] === undefined)
      stale(
        "policyOnlyDelegations",
        app,
        "the Delivery policy no longer names it",
      );
    else if (inputs.deliveryDelegations[app] !== undefined)
      stale("policyOnlyDelegations", app, "the catalog delegates it now");
  }
  return findings;
}

function orphanImageFinding(image: string, where: string): Finding {
  return {
    subject: "catalog",
    item: `image ${image} is ${where} but no catalog service has a first-party image:${image} component`,
  };
}

export function registrationFindings(inputs: RegistrationInputs): Finding[] {
  const catalogImages = new Set(inputs.services.flatMap((s) => s.images));
  return [
    ...inputs.services.flatMap((service) => serviceFindings(service, inputs)),
    ...[...inputs.registryImages]
      .filter(
        (img) =>
          !catalogImages.has(img) &&
          !(
            img in inputs.exemptions.pendingPrivateImages &&
            (inputs.privateRegistryImages === undefined ||
              inputs.privateRegistryImages.has(img))
          ),
      )
      .map((img) => orphanImageFinding(img, `in ${IMAGE_REGISTRY}`)),
    ...[...inputs.applicationTargets, ...inputs.infrastructureTargets]
      .filter((img) => !catalogImages.has(img))
      .map((img) =>
        orphanImageFinding(img, `a build target in ${IMAGE_TARGETS}`),
      ),
    ...delegationFindings(inputs),
    ...staleExemptionFindings(inputs),
  ];
}

/** The findings as a checklist grouped by subject. */
export function formatChecklist(findings: readonly Finding[]): string {
  const bySubject = new Map<string, string[]>();
  for (const { subject, item } of findings)
    bySubject.set(subject, [...(bySubject.get(subject) ?? []), item]);
  return [...bySubject]
    .map(([s, items]) => `${s}\n${items.map((i) => `  [ ] ${i}`).join("\n")}`)
    .join("\n\n");
}

if (import.meta.main) {
  const inputs = await loadRegistrationInputs();
  const [revisionFindings, privateImageFindings, documentFindings] =
    await Promise.all([
      immutableRevisionFindings(),
      privateImageProvisioningFindings({ inputs }),
      catalogDocumentFindings(),
    ]);
  const findings = [
    ...registrationFindings(inputs),
    ...revisionFindings,
    ...privateImageFindings,
    ...documentFindings,
  ];
  if (findings.length > 0) {
    console.error(
      `Service registration is incomplete (${String(findings.length)} item(s)):\n\n${formatChecklist(findings)}`,
    );
    process.exit(1);
  }
  console.log("Service registration is complete.");
}
