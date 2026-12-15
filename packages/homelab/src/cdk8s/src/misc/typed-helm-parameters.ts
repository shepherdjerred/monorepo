/**
 * Utility functions for converting between typed Helm values and ArgoCD parameters
 */

import { z } from "zod";

export type HelmParameter = { name: string; value: string };

const ObjectSchema = z.record(z.string(), z.unknown());
const ArraySchema = z.array(z.unknown());
const PrimitiveSchema = z.union([z.string(), z.number(), z.boolean()]);

function formatParameterValue(value: unknown): string {
  const arrayParseResult = ArraySchema.safeParse(value);
  if (arrayParseResult.success) {
    return JSON.stringify(arrayParseResult.data);
  }
  const nestedObjectResult = ObjectSchema.safeParse(value);
  if (nestedObjectResult.success) {
    return JSON.stringify(nestedObjectResult.data);
  }
  const primitiveResult = PrimitiveSchema.safeParse(value);
  return primitiveResult.success
    ? String(primitiveResult.data)
    : JSON.stringify(value);
}

/**
 * Convert a typed Helm values object to ArgoCD parameters array (dot notation)
 */
export function valuesToParameters(
  values: Record<string, unknown>,
  prefix = "",
): HelmParameter[] {
  const parameters: HelmParameter[] = [];

  for (const [key, value] of Object.entries(values)) {
    if (value === null || value === undefined) {
      continue;
    }

    const fullKey = prefix ? `${prefix}.${key}` : key;
    const objectParseResult = ObjectSchema.safeParse(value);
    if (objectParseResult.success && !ArraySchema.safeParse(value).success) {
      // Recursively handle nested objects
      parameters.push(...valuesToParameters(objectParseResult.data, fullKey));
    } else {
      parameters.push({
        name: fullKey,
        value: formatParameterValue(value),
      });
    }
  }

  return parameters;
}

import type { HelmChartValuesMap } from "@shepherdjerred/homelab/cdk8s/generated/helm/chart-values-map.ts";

/** A chart with committed, generated values types. */
export type HelmChartName = keyof HelmChartValuesMap;

export type HelmValuesForChart<TChart extends HelmChartName> =
  HelmChartValuesMap[TChart];
