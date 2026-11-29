import { configurationDocument } from "@shepherdjerred/ops-model/catalog-document-shape.ts";
import {
  kustomizeImageName,
  renderArtifactParameter,
  type RecipeDefinition,
} from "./recipe-contract.ts";

/**
 * The one renderer of the ArgoCD Application a `kubernetes-application`
 * recipe describes for a selection (T2). Pure and I/O-free; the executor's
 * create and update path calls it.
 */

/** Ownership marker Delivery writes into every Application body it manages. */
export const DELIVERY_ENVIRONMENT_ANNOTATION =
  "delivery.shepherdjerred.com/environment";
/** ArgoCD's finalizer that cascades deletion to the Application's resources. */
export const RESOURCES_FINALIZER = "resources-finalizer.argocd.argoproj.io";

export type RenderArtifact = { uri: string; version: string; digest: string };

/**
 * Helm parameters as literal strings: sorted, forced to strings, and with
 * strvals' separators escaped so JSON values survive intact.
 */
export function helmParameters(values: Readonly<Record<string, string>>) {
  return Object.entries(values)
    .toSorted(([left], [right]) => left.localeCompare(right))
    .map(([name, value]) => ({
      name,
      value: value.replaceAll(/[\\{},]/gu, String.raw`\$&`),
      forceString: true as const,
    }));
}

function selected(
  artifacts: Readonly<Record<string, RenderArtifact>>,
  component: string,
): RenderArtifact {
  const artifact = artifacts[component];
  if (artifact === undefined)
    throw new Error(
      `The selected set revision has no artifact for ${component}`,
    );
  return artifact;
}

type KubernetesRecipe = Extract<
  RecipeDefinition,
  { kind: "kubernetes-application" }
>;

function hasValueAtPath(value: unknown, path: string): boolean {
  let current = value;
  for (const part of path.split(".")) {
    if (
      typeof current !== "object" ||
      current === null ||
      Array.isArray(current)
    )
      return false;
    if (!Object.hasOwn(current, part)) return false;
    current = Object.entries(current).find(([key]) => key === part)?.[1];
  }
  return true;
}

function source(
  recipe: KubernetesRecipe,
  configuration: Readonly<Record<string, string>>,
  artifacts: Readonly<Record<string, RenderArtifact>>,
) {
  const body = recipe.application.source;
  const revision = selected(artifacts, recipe.chartComponent).version;
  if (!("chart" in body)) {
    if (Object.keys(configuration).length > 0)
      throw new Error("A Git source takes no Helm configuration");
    // ArgoCD syncs exactly the acquired commit, never a tag or branch that
    // could move under the selection.
    if (!/^[a-f0-9]{40}$/u.test(revision))
      throw new Error(
        `A Git source syncs an exact commit; ${recipe.chartComponent} has version ${revision}`,
      );
    const images = kustomizeImages(recipe, artifacts);
    // ArgoCD stores no empty `kustomize` object, so the readback of a source
    // without overrides must not expect one.
    return images.length === 0
      ? { repoURL: body.repoURL, path: body.path, targetRevision: revision }
      : {
          repoURL: body.repoURL,
          path: body.path,
          targetRevision: revision,
          kustomize: { images },
        };
  }
  const values = helmValues(recipe, configuration, artifacts);
  const parameters = helmParameters(values.parameters);
  const helm = {
    ...body.helm,
    ...(values.valuesObject === undefined
      ? {}
      : { valuesObject: values.valuesObject }),
    // ArgoCD stores no empty `parameters` list and no empty `helm` object, so
    // the readback of an Application without them must not expect them.
    ...(parameters.length === 0 ? {} : { parameters }),
  };
  return Object.keys(helm).length === 0
    ? { repoURL: body.repoURL, chart: body.chart, targetRevision: revision }
    : {
        repoURL: body.repoURL,
        chart: body.chart,
        targetRevision: revision,
        helm,
      };
}

/**
 * A Git source's Kustomize image overrides, `<name>=<reference>`, sorted by
 * name: each replaces the image the directory names with the selected
 * artifact, so an upstream directory that leaves a placeholder image (or
 * pins a tag) syncs exactly the acquired digest.
 */
function kustomizeImages(
  recipe: KubernetesRecipe,
  artifacts: Readonly<Record<string, RenderArtifact>>,
): string[] {
  return Object.entries(recipe.artifactParameters)
    .map(([path, parameter]) => {
      const name = kustomizeImageName(path);
      if (name === null)
        throw new Error(`${path} is not a Kustomize image override`);
      return {
        name,
        image: `${name}=${renderArtifactParameter(
          parameter.format,
          selected(artifacts, parameter.component),
        )}`,
      };
    })
    .toSorted((left, right) => left.name.localeCompare(right.name))
    .map(({ image }) => image);
}

/**
 * The Helm values a Helm-source recipe renders before strvals escaping:
 * configuration parameters, the Minecraft image repository when required,
 * artifact parameters in their formats, and the configuration's
 * `helm.valuesObject`.
 */
export function helmValues(
  recipe: KubernetesRecipe,
  configuration: Readonly<Record<string, string>>,
  artifacts: Readonly<Record<string, RenderArtifact>>,
): { parameters: Record<string, string>; valuesObject: unknown } {
  const document = configurationDocument(configuration);
  const parameters: Record<string, string> = { ...document.helm.parameters };
  const minecraftUpgrade = recipe.steps.find(
    (step) => step.kind === "minecraft-upgrade",
  );
  // The Minecraft chart joins this immutable image's repository with the
  // version@digest from its image.tag binding. Derive both from the selection
  // so the executor and the independent recovery reader render the same body.
  if (minecraftUpgrade !== undefined) {
    parameters["image.repository"] = selected(
      artifacts,
      minecraftUpgrade.imageComponent,
    ).uri;
  }
  for (const [path, parameter] of Object.entries(recipe.artifactParameters)) {
    if (
      parameter.optional === true &&
      hasValueAtPath(document.helm.valuesObject, path)
    )
      throw new Error(
        `Configuration sets ${path}, which the artifact parameter binds`,
      );
    if (parameters[path] !== undefined)
      throw new Error(
        `Configuration sets ${path}, which the artifact parameter binds`,
      );
    if (
      parameter.optional === true &&
      artifacts[parameter.component] === undefined
    )
      continue;
    parameters[path] = renderArtifactParameter(
      parameter.format,
      selected(artifacts, parameter.component),
    );
  }
  return { parameters, valuesObject: document.helm.valuesObject };
}

/**
 * The full Application for one environment's selection: the recipe body,
 * the source artifact's version as the source revision, Helm values from the
 * configuration's `helm.valuesObject`, and parameters from the configuration
 * and the artifact parameters in their formats. Automation stays off while a
 * deployment owns the target; self-heal on the accepted exact source is the
 * adapter's decision after acceptance (T4).
 */
export function renderApplication(input: {
  recipe: RecipeDefinition;
  environmentId: string;
  configuration: Readonly<Record<string, string>>;
  artifacts: Readonly<Record<string, RenderArtifact>>;
}) {
  const { recipe } = input;
  if (recipe.kind !== "kubernetes-application")
    throw new Error(
      `A ${recipe.kind} recipe does not describe an ArgoCD Application`,
    );
  const body = recipe.application;
  const rendered = source(recipe, input.configuration, input.artifacts);
  const finalizers = body.metadata.finalizers.filter(
    (finalizer) => finalizer !== RESOURCES_FINALIZER,
  );
  return {
    apiVersion: "argoproj.io/v1alpha1" as const,
    kind: "Application" as const,
    metadata: {
      name: body.name,
      namespace: "argocd",
      labels: body.metadata.labels,
      annotations: {
        ...body.metadata.annotations,
        [DELIVERY_ENVIRONMENT_ANNOTATION]: input.environmentId,
      },
      finalizers:
        body.lifecycle === "cascade"
          ? [...finalizers, RESOURCES_FINALIZER]
          : finalizers,
    },
    spec: {
      project: body.project,
      destination: body.destination,
      source: rendered,
      syncPolicy: {
        automated: { enabled: false },
        syncOptions: body.syncOptions,
      },
      ignoreDifferences: body.ignoreDifferences,
      ...(body.revisionHistoryLimit === undefined
        ? {}
        : { revisionHistoryLimit: body.revisionHistoryLimit }),
    },
  };
}
export type RenderedApplication = ReturnType<typeof renderApplication>;
