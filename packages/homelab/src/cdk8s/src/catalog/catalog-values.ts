import type { App } from "cdk8s";
import { z } from "zod";
import type { PipelineDefinition } from "@shepherdjerred/delivery/contract";
import {
  SCOUT_SUPPORT_INBOX_ARCHIVES,
  SCOUT_SUPPORT_INBOX_EPOCH,
  SCOUT_SUPPORT_INBOX_EPOCH_KEY,
  SCOUT_SUPPORT_INBOX_EPOCH_POINTER,
} from "@shepherdjerred/ops-model/static-release-targets.ts";
import type {
  ArtifactParameter,
  ArtifactParameterFormat,
} from "@shepherdjerred/delivery/model-contract";
import { forumBundlePolicy } from "@shepherdjerred/ops-model/forum-bundle-policy.ts";
import {
  ACQUIRED_IMAGE_PARAMETERS,
  IMAGE_PARAMETER_COMPONENTS,
} from "@shepherdjerred/homelab/cdk8s/src/catalog/catalog-targets.ts";
import {
  helmPath,
  mapStrings,
  rootRendered,
  walkStrings,
} from "@shepherdjerred/homelab/cdk8s/src/catalog/catalog-applications.ts";

/**
 * Artifact parameters (Delivery model, P4 and C2): the Helm values a
 * deployment binds to components, read from a first-party chart's templates
 * or split out of an upstream chart's values.
 */

const CHART_IMAGE_REFERENCE =
  /\(get \(get \(\.Values\.delivery \| default dict\) "(images|dependencies)" \| default dict\) "([a-z0-9.-]+)"\)/gu;

export type CatalogConfigurationValues = {
  content: Record<string, string>;
  forwardOnly: string[];
};

/** Freeze the chart values and forward-only configuration keys (F3). */
export function catalogConfigurationContent(
  environmentId: string,
  parameters: Readonly<Record<string, string>> | undefined,
  values: Record<string, unknown>,
): CatalogConfigurationValues {
  const content = { ...parameters };
  const forwardOnly: string[] = [];
  const xenforo = content["forum.xenforoVersion"];
  if (xenforo !== undefined) {
    if (xenforo !== forumBundlePolicy.xenforoVersion)
      throw new Error(
        "The forum configuration and the forum bundle policy name different XenForo versions",
      );
    // A JSON pointer into the configuration's structured view (F3), where
    // every content key but `helm.valuesObject` is a Helm parameter.
    forwardOnly.push("/helm/parameters/forum.xenforoVersion");
  }
  const reportLakeEpoch = content["scout.reportLakeSchemaEpoch"];
  if (reportLakeEpoch !== undefined) {
    if (!/^[1-9]\d*$/u.test(reportLakeEpoch))
      throw new Error(
        "The Scout configuration must set scout.reportLakeSchemaEpoch to a positive integer epoch",
      );
    forwardOnly.push("/helm/parameters/scout.reportLakeSchemaEpoch");
  }
  const supportInboxEpoch = content[SCOUT_SUPPORT_INBOX_EPOCH_KEY];
  if (supportInboxEpoch !== undefined) {
    if (
      supportInboxEpoch !== SCOUT_SUPPORT_INBOX_EPOCH ||
      (environmentId !== "scout-for-lol/beta" &&
        environmentId !== "scout-for-lol/prod")
    )
      throw new Error(
        `Unsupported Scout Support inbox schema epoch for ${environmentId}`,
      );
    forwardOnly.push(SCOUT_SUPPORT_INBOX_EPOCH_POINTER);
  }
  if (environmentId === "media/prod") {
    content["mediaSchemaGeneration"] = "2";
    forwardOnly.push("/helm/parameters/mediaSchemaGeneration");
  }
  if (Object.keys(values).length > 0)
    content["helm.valuesObject"] = JSON.stringify(values);
  return { content, forwardOnly };
}

export function catalogPipelineConfiguration(
  environmentId: string,
  registration:
    | {
        pipeline: PipelineDefinition;
        environment: { configuration: Readonly<Record<string, string>> };
      }
    | undefined,
  values: Record<string, unknown>,
) {
  const configuration = catalogConfigurationContent(
    environmentId,
    registration?.environment.configuration,
    values,
  );
  const pipeline = registration?.pipeline;
  if (configuration.content[SCOUT_SUPPORT_INBOX_EPOCH_KEY] === undefined)
    return { configuration, pipeline };
  if (pipeline?.kind !== "argocd" || pipeline.scoutSite === undefined)
    throw new Error(
      "Scout Support inbox epoch requires a combined Scout release",
    );
  const archiveComponent =
    SCOUT_SUPPORT_INBOX_ARCHIVES[pipeline.scoutSite.bucket];
  if (archiveComponent === undefined)
    throw new Error(
      "Scout Support inbox epoch requires a canonical Scout bucket",
    );
  return {
    configuration,
    pipeline: {
      ...pipeline,
      scoutSite: { ...pipeline.scoutSite, archiveComponent },
    },
  };
}
const CHART_OWN_IMAGE =
  /\.Values\.delivery\.image\b|\(\.Values\.delivery \| default dict\) "image"\)/u;
const ROOT_TEMPLATE_DEPENDENCY =
  /\(get \(get \(\.Values\.delivery \| default dict\) "dependencies" \| default dict\) "([a-z0-9.-]+)"\)/u;
const PINNED_DIGEST = /sha256:[a-f0-9]{64}/u;
/** The root's tag-only projection of a dependency digest (openebs's zfs-driver plugin). */
const SELECTED_DIGEST_TEMPLATE = '{{ printf "selected@%s"';

/**
 * An artifact parameter in the shape its Helm path takes: a `selected@`
 * template only the digest, a `.tag` path (whose chart prefixes its own
 * repository) `<version>@<digest>`, and every other path a complete
 * reference.
 */
export function artifactParameter(
  path: string,
  component: string,
  value?: string,
): ArtifactParameter {
  const format: ArtifactParameterFormat =
    value?.startsWith(SELECTED_DIGEST_TEMPLATE) === true
      ? "selected-digest"
      : path === "digest" ||
          path === "sha" ||
          path.endsWith(".digest") ||
          path.endsWith(".sha")
        ? "digest"
        : path === "tag" ||
            path === "version" ||
            path.endsWith(".tag") ||
            path.endsWith(".version")
          ? "tag-digest"
          : "reference";
  return { component, format };
}

/** The Delivery image parameters a first-party chart's templates require. */
export function chartImageParameters(
  app: App,
  chartName: string,
  ownImage: string | undefined,
): Record<string, ArtifactParameter> {
  const chart = app.charts.find((candidate) => candidate.node.id === chartName);
  if (chart === undefined)
    throw new Error(`Repository chart ${chartName} is not synthesized`);
  const parameters: Record<string, ArtifactParameter> = {};
  walkStrings(chart.toJson(), [], (text) => {
    for (const match of text.matchAll(CHART_IMAGE_REFERENCE)) {
      const [, kind = "", name = ""] = match;
      const parameter = `delivery.${kind}.${name}`;
      parameters[parameter] = artifactParameter(
        parameter,
        IMAGE_PARAMETER_COMPONENTS[parameter] ?? `image:${name}`,
      );
    }
    if (CHART_OWN_IMAGE.test(text)) {
      if (ownImage === undefined)
        throw new Error(
          `Chart ${chartName} reads delivery.image without one first-party image`,
        );
      parameters["delivery.image"] = artifactParameter(
        "delivery.image",
        ownImage,
      );
    }
  });
  return parameters;
}

function child(container: unknown, segment: string | number): unknown {
  if (typeof segment === "number" && Array.isArray(container))
    return z.array(z.unknown()).parse(container).at(segment);
  if (typeof container === "object" && container !== null)
    return Reflect.get(container, segment);
  throw new TypeError(
    `Values path segment ${String(segment)} is not a container`,
  );
}

/** Delete one leaf in place; an array element keeps its other fields. */
function removePath(root: unknown, path: readonly (string | number)[]): void {
  const last = path.at(-1);
  if (typeof last !== "string")
    throw new TypeError(`Bound value ${helmPath(path)} is not an object field`);
  const parent = path
    .slice(0, -1)
    .reduce<unknown>((cursor, segment) => child(cursor, segment), root);
  if (
    typeof parent !== "object" ||
    parent === null ||
    !Object.hasOwn(parent, last)
  )
    throw new Error(`Bound value ${helmPath(path)} is absent`);
  Reflect.deleteProperty(parent, last);
}

/**
 * Split an upstream chart's values into the image bindings and the rest. A
 * value the root templated from `delivery.dependencies` binds that reference
 * component; a value pinning an acquired image binds the component the
 * reviewed table names. Any other pinned digest fails.
 */
export function splitUpstreamValues(
  application: string,
  values: Record<string, unknown>,
): {
  parameters: Record<string, ArtifactParameter>;
  values: Record<string, unknown>;
} {
  const acquired = ACQUIRED_IMAGE_PARAMETERS[application] ?? {};
  const parameters: Record<string, ArtifactParameter> = {};
  const bound: (string | number)[][] = [];
  walkStrings(values, [], (text, path) => {
    const parameter = helmPath(path);
    const dependency = ROOT_TEMPLATE_DEPENDENCY.exec(text)?.[1];
    if (dependency !== undefined) {
      parameters[parameter] = artifactParameter(
        parameter,
        `image:${dependency}`,
        text,
      );
      bound.push(path);
    } else if (
      rootRendered(text, `${application} value ${parameter}`) !== text
    ) {
      // An upstream-chart template the root render unescapes; not an image.
    } else if (acquired[parameter] !== undefined) {
      parameters[parameter] = artifactParameter(parameter, acquired[parameter]);
      bound.push(path);
    } else if (PINNED_DIGEST.test(text))
      throw new Error(
        `${application} value ${parameter} pins an image without a component`,
      );
  });
  const unused = Object.keys(acquired).filter(
    (parameter) => parameters[parameter] === undefined,
  );
  if (unused.length > 0)
    throw new Error(
      `${application} acquired image parameters match no value: ${unused.join(", ")}`,
    );
  const stripped = structuredClone(values);
  for (const path of bound) removePath(stripped, path);
  return {
    parameters,
    values: z
      .record(z.string(), z.unknown())
      .parse(
        mapStrings(stripped, (text) =>
          rootRendered(text, `${application} values`),
        ),
      ),
  };
}

/** One Kustomize image override: `<name>=<image>`. */
const KUSTOMIZE_IMAGE_OVERRIDE = /^([a-z0-9]+(?:[._/-][a-z0-9]+)*)=(\S+)$/u;

/**
 * A Git source's Kustomize image overrides as artifact parameters: each must
 * pin an image the reviewed table binds under `kustomize.images.<name>`, and
 * the deployment renders the selected artifact in place of the literal.
 */
export function kustomizeImageParameters(
  application: string,
  images: readonly string[],
): Record<string, ArtifactParameter> {
  const acquired = ACQUIRED_IMAGE_PARAMETERS[application] ?? {};
  const parameters: Record<string, ArtifactParameter> = {};
  for (const image of images) {
    const [, name] = KUSTOMIZE_IMAGE_OVERRIDE.exec(image) ?? [];
    if (name === undefined)
      throw new Error(
        `${application} Kustomize image ${image} is not <name>=<image>`,
      );
    const parameter = `kustomize.images.${name}`;
    const component = acquired[parameter];
    if (component === undefined)
      throw new Error(
        `${application} Kustomize image ${name} pins an image without a component`,
      );
    parameters[parameter] = { component, format: "reference" };
  }
  const unused = Object.keys(acquired).filter(
    (parameter) => parameters[parameter] === undefined,
  );
  if (unused.length > 0)
    throw new Error(
      `${application} acquired image parameters match no value: ${unused.join(", ")}`,
    );
  return parameters;
}
