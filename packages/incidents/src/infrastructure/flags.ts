/**
 * Incidents behavior flags, in Hub's `alert-dashboard` namespace and read from
 * the `alert-dashboard/prod` deployment through Hub's process-wide flag client.
 * Every value is resolved per call, so a flag flip applies without a restart.
 */
import { defineConfig } from "@shepherdjerred/config";
import type { ConfigSource } from "@shepherdjerred/config/source.ts";
import { createFlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import {
  flagValueKind,
  flagValueSchema,
} from "@shepherdjerred/feature-flags/flag-value-schemas.ts";
import { managedBooleanDefault } from "@shepherdjerred/feature-flags/managed-flag-inventory.ts";
import { z } from "zod";
import type { IncidentsSettings } from "#domain/model.ts";

export type IncidentsFlagReader = {
  readonly read: () => Promise<IncidentsSettings>;
};

/** Hub's evaluation entity (the bucketing key it already uses). */
const TARGETING_KEY = "alert-dashboard";

export const INCIDENTS_FLAG_KEYS = {
  enabled: "alert-dashboard-incidents-enabled",
  autoOpenAlertmanager:
    "alert-dashboard-incidents-auto-open-alertmanager-enabled",
  autoOpenMainCi: "alert-dashboard-incidents-auto-open-main-ci-enabled",
  takeoverGraceSeconds: "alert-dashboard-incidents-takeover-grace-seconds",
  dispatchLeaseSeconds: "alert-dashboard-incidents-dispatch-lease-seconds",
  takeoverSpawnEnabled: "alert-dashboard-incidents-takeover-spawn-enabled",
  takeoverProvider: "alert-dashboard-incidents-takeover-provider",
  takeoverModelTier: "alert-dashboard-incidents-takeover-model-tier",
  takeoverEffort: "alert-dashboard-incidents-takeover-effort",
} as const satisfies Record<keyof IncidentsSettings, string>;

export const DEFAULT_INCIDENTS_SETTINGS: IncidentsSettings = {
  enabled: managedBooleanDefault(INCIDENTS_FLAG_KEYS.enabled),
  autoOpenAlertmanager: managedBooleanDefault(
    INCIDENTS_FLAG_KEYS.autoOpenAlertmanager,
  ),
  autoOpenMainCi: managedBooleanDefault(INCIDENTS_FLAG_KEYS.autoOpenMainCi),
  takeoverGraceSeconds: 600,
  dispatchLeaseSeconds: 600,
  takeoverSpawnEnabled: managedBooleanDefault(
    INCIDENTS_FLAG_KEYS.takeoverSpawnEnabled,
  ),
  takeoverProvider: "auto",
  takeoverModelTier: "flagship",
  takeoverEffort: "high",
};

const FLAG_ONLY = ["flag", "default"] as const;
const BooleanSchema = z.boolean();
const D = DEFAULT_INCIDENTS_SETTINGS;
const K = INCIDENTS_FLAG_KEYS;

const DEFINITION = {
  enabled: {
    schema: BooleanSchema,
    sources: FLAG_ONLY,
    default: D.enabled,
    names: { flag: K.enabled },
  },
  autoOpenAlertmanager: {
    schema: BooleanSchema,
    sources: FLAG_ONLY,
    default: D.autoOpenAlertmanager,
    names: { flag: K.autoOpenAlertmanager },
  },
  autoOpenMainCi: {
    schema: BooleanSchema,
    sources: FLAG_ONLY,
    default: D.autoOpenMainCi,
    names: { flag: K.autoOpenMainCi },
  },
  takeoverGraceSeconds: {
    schema: flagValueSchema(K.takeoverGraceSeconds),
    sources: FLAG_ONLY,
    default: D.takeoverGraceSeconds,
    names: { flag: K.takeoverGraceSeconds },
  },
  dispatchLeaseSeconds: {
    schema: flagValueSchema(K.dispatchLeaseSeconds),
    sources: FLAG_ONLY,
    default: D.dispatchLeaseSeconds,
    names: { flag: K.dispatchLeaseSeconds },
  },
  takeoverSpawnEnabled: {
    schema: BooleanSchema,
    sources: FLAG_ONLY,
    default: D.takeoverSpawnEnabled,
    names: { flag: K.takeoverSpawnEnabled },
  },
  takeoverProvider: {
    schema: flagValueSchema(K.takeoverProvider),
    sources: FLAG_ONLY,
    default: D.takeoverProvider,
    names: { flag: K.takeoverProvider },
  },
  takeoverModelTier: {
    schema: flagValueSchema(K.takeoverModelTier),
    sources: FLAG_ONLY,
    default: D.takeoverModelTier,
    names: { flag: K.takeoverModelTier },
  },
  takeoverEffort: {
    schema: flagValueSchema(K.takeoverEffort),
    sources: FLAG_ONLY,
    default: D.takeoverEffort,
    names: { flag: K.takeoverEffort },
  },
} as const;

/** Hub's flag source for these keys. */
export function incidentsFlagSource(): ConfigSource {
  return createFlagConfigSource({
    targetingKey: TARGETING_KEY,
    kinds: {
      enabled: "boolean",
      autoOpenAlertmanager: "boolean",
      autoOpenMainCi: "boolean",
      takeoverGraceSeconds: flagValueKind(K.takeoverGraceSeconds),
      dispatchLeaseSeconds: flagValueKind(K.dispatchLeaseSeconds),
      takeoverSpawnEnabled: "boolean",
      takeoverProvider: flagValueKind(K.takeoverProvider),
      takeoverModelTier: flagValueKind(K.takeoverModelTier),
      takeoverEffort: flagValueKind(K.takeoverEffort),
    },
  });
}

/**
 * Resolve every incidents setting per call. A failing flag source falls back
 * to the inventory default (and warns); an invalid present value throws.
 */
export function createIncidentsFlagReader(
  source: ConfigSource = incidentsFlagSource(),
): IncidentsFlagReader {
  const resolver = defineConfig({
    definition: DEFINITION,
    sources: { flag: source },
    hooks: {
      onSourceError: (key, sourceName, message) => {
        console.warn(
          JSON.stringify({
            level: "warn",
            message: "incidents_config_source_error",
            key,
            source: sourceName,
            error: message,
          }),
        );
      },
    },
  });
  return {
    read: async () => {
      const [
        enabled,
        autoOpenAlertmanager,
        autoOpenMainCi,
        takeoverGraceSeconds,
        dispatchLeaseSeconds,
        takeoverSpawnEnabled,
        takeoverProvider,
        takeoverModelTier,
        takeoverEffort,
      ] = await Promise.all([
        resolver.value("enabled"),
        resolver.value("autoOpenAlertmanager"),
        resolver.value("autoOpenMainCi"),
        resolver.value("takeoverGraceSeconds"),
        resolver.value("dispatchLeaseSeconds"),
        resolver.value("takeoverSpawnEnabled"),
        resolver.value("takeoverProvider"),
        resolver.value("takeoverModelTier"),
        resolver.value("takeoverEffort"),
      ]);
      return {
        enabled,
        autoOpenAlertmanager,
        autoOpenMainCi,
        takeoverGraceSeconds,
        dispatchLeaseSeconds,
        takeoverSpawnEnabled,
        takeoverProvider,
        takeoverModelTier,
        takeoverEffort,
      };
    },
  };
}

/** Fixed settings for tests and fixture mode; unspecified keys use the inventory defaults. */
export function staticIncidentsFlags(
  overrides: Partial<IncidentsSettings> = {},
): IncidentsFlagReader {
  const settings = { ...DEFAULT_INCIDENTS_SETTINGS, ...overrides };
  return { read: () => Promise.resolve(settings) };
}
