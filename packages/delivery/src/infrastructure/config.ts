import { defineConfig } from "@shepherdjerred/config";
import { createFlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import {
  flagValueKind,
  flagValueSchema,
} from "@shepherdjerred/feature-flags/flag-value-schemas.ts";
import { z } from "zod";
import { DeliveryError } from "#domain/error.ts";
import { PrincipalSchema } from "#shared/contract.ts";

/** The only scopes an attestation credential holds besides `attest` (X13). */
const ATTESTOR_SCOPES: ReadonlySet<string> = new Set(["read", "attest"]);

export const MachineCredentialSchema = z
  .object({
    token: z.string().min(32),
    principal: PrincipalSchema.refine(
      (value) => value.kind === "machine" && !value.scopes.includes("approve"),
      "Machines cannot approve releases",
    ).refine(
      (value) =>
        !value.scopes.includes("attest") ||
        value.scopes.every((scope) => ATTESTOR_SCOPES.has(scope)),
      "An attestation credential is a distinct operator identity; it only reads and attests",
    ),
  })
  .strict();

/**
 * The configured machine credentials. An attestor's identity holds exactly
 * one credential, so no other entry can give the same principal execute,
 * deploy or publish authority (X13).
 */
const MachineCredentialsSchema = z
  .array(MachineCredentialSchema)
  .superRefine((credentials, context) => {
    for (const { principal } of credentials)
      if (
        principal.scopes.includes("attest") &&
        credentials.filter((entry) => entry.principal.id === principal.id)
          .length > 1
      )
        context.addIssue({
          code: "custom",
          message: `Attestor ${principal.id} holds more than one credential`,
        });
  });
export const BootstrapSchema = z
  .object({
    DATABASE_URL: z.url(),
    HOST: z.string().default("0.0.0.0"),
    PORT: z.coerce.number().int().min(1).max(65_535).default(7353),
    PUBLIC_ORIGIN: z.url().default("http://localhost:7353"),
    WOODPECKER_URL: z.url().default("https://woodpecker.sjer.red"),
    WOODPECKER_REPO_ID: z.coerce.number().int().positive().default(1),
    WOODPECKER_TOKEN: z.string().min(1).optional(),
    ARGOCD_SERVER_URL: z.url().default("https://argocd.sjer.red"),
    ARGOCD_RECOVERY_TOKEN: z.string().min(1).optional(),
    DELIVERY_GH_TOKEN: z.string().min(1).optional(),
    // Provision separately in 1Password; absence keeps image-refresh signing closed.
    DELIVERY_IMAGE_REFRESH_SIGNING_KEY: z.string().min(1).optional(),
    DELIVERY_IMAGE_REFRESH_REGISTRY_USERNAME: z.string().min(1).optional(),
    DELIVERY_IMAGE_REFRESH_REGISTRY_TOKEN: z.string().min(1).optional(),
    DELIVERY_IMAGE_REFRESH_TLS_DIR: z.string().min(1).optional(),
    FLAGS_URL: z.url().optional(),
    DELIVERY_FORUM_S3_ACCESS_KEY_ID: z.string().min(1).optional(),
    DELIVERY_FORUM_S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
    DELIVERY_FORUM_OBSERVATION_TOKEN: z.string().min(1).optional(),
    DELIVERY_TRMNL_S3_ACCESS_KEY_ID: z.string().min(1).optional(),
    DELIVERY_TRMNL_S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
    TRMNL_API_KEY: z.string().min(1).optional(),
    DELIVERY_MACHINE_CREDENTIALS: z
      .string()
      .transform((value, context) => {
        try {
          const raw: unknown = JSON.parse(value);
          return MachineCredentialsSchema.parse(raw);
        } catch {
          context.addIssue({
            code: "custom",
            message: "Invalid machine credential configuration",
          });
          return z.NEVER;
        }
      })
      .default([]),
    ENVIRONMENT: z
      .enum(["production", "beta", "development", "test"])
      .default("production"),
  })
  .superRefine((value, context) => {
    if (
      (value.DELIVERY_IMAGE_REFRESH_REGISTRY_USERNAME === undefined) !==
      (value.DELIVERY_IMAGE_REFRESH_REGISTRY_TOKEN === undefined)
    )
      context.addIssue({
        code: "custom",
        message:
          "Image refresh read-only registry credentials must be provisioned together",
      });
    const trmnl = [
      value.DELIVERY_TRMNL_S3_ACCESS_KEY_ID,
      value.DELIVERY_TRMNL_S3_SECRET_ACCESS_KEY,
      value.TRMNL_API_KEY,
    ];
    if (trmnl.some((field) => field !== undefined) && trmnl.includes(undefined))
      context.addIssue({
        code: "custom",
        message:
          "TRMNL archive reader and fixed plugin API key must be provisioned together",
      });
    if (
      (value.DELIVERY_FORUM_S3_ACCESS_KEY_ID === undefined) !==
      (value.DELIVERY_FORUM_S3_SECRET_ACCESS_KEY === undefined)
    )
      context.addIssue({
        code: "custom",
        message:
          "Forum archive reader credentials must be provisioned together",
      });
  });
function operatorLoginsUnavailableError() {
  return new DeliveryError(
    "UNAVAILABLE",
    "Operator authorization snapshot is temporarily unavailable",
  );
}
export function behaviorConfig(stage: string) {
  const unavailableFlags = new Set<string>();
  let operatorSourceFailed = false;
  const resolver = defineConfig({
    definition: {
      writesEnabled: {
        schema: z.boolean(),
        sources: ["flag", "default"],
        default: false,
        names: { flag: "delivery-writes-enabled" },
      },
      enabledEnvironments: {
        schema: flagValueSchema("delivery-enabled-environments"),
        sources: ["flag", "default"],
        default: "[]",
        names: { flag: "delivery-enabled-environments" },
      },
      operatorLogins: {
        schema: flagValueSchema("delivery-operator-logins"),
        sources: ["flag", "default"],
        default: "[]",
        names: { flag: "delivery-operator-logins" },
      },
      enrichmentSources: {
        schema: flagValueSchema("delivery-enrichment-sources"),
        sources: ["flag", "default"],
        default: "[]",
        names: { flag: "delivery-enrichment-sources" },
      },
      /** Simultaneously owned deployments across the executor (model D10). */
      executorConcurrency: {
        schema: flagValueSchema("delivery-executor-concurrency"),
        sources: ["flag", "default"],
        default: 4,
        names: { flag: "delivery-executor-concurrency" },
      },
      /** How long an owned deployment stays provably owned without renewal (model D7). */
      leaseSeconds: {
        schema: flagValueSchema("delivery-lease-seconds"),
        sources: ["flag", "default"],
        default: 900,
        names: { flag: "delivery-lease-seconds" },
      },
    },
    sources: {
      flag: createFlagConfigSource({
        targetingKey: "delivery",
        attributes: { stage },
        requireFreshSnapshot: true,
        onUnavailable: (flag) => {
          unavailableFlags.add(flag);
        },
        kinds: {
          writesEnabled: "boolean",
          enabledEnvironments: flagValueKind("delivery-enabled-environments"),
          operatorLogins: flagValueKind("delivery-operator-logins"),
          enrichmentSources: flagValueKind("delivery-enrichment-sources"),
          executorConcurrency: flagValueKind("delivery-executor-concurrency"),
          leaseSeconds: flagValueKind("delivery-lease-seconds"),
        },
      }),
    },
    hooks: {
      onSourceError: (key, source) => {
        if (key === "operatorLogins") operatorSourceFailed = true;
        console.warn(
          JSON.stringify({
            message: "delivery_config_source_error",
            key,
            source,
          }),
        );
      },
    },
  });
  return {
    ...resolver,
    get: async <K extends (typeof resolver.keys)[number]>(
      key: K,
      context?: Parameters<typeof resolver.get>[1],
    ) => {
      if (key === "operatorLogins") {
        unavailableFlags.delete("delivery-operator-logins");
        operatorSourceFailed = false;
      }
      const resolved = await resolver.get(key, context);
      if (key === "operatorLogins" && operatorSourceFailed) {
        throw operatorLoginsUnavailableError();
      }
      return resolved;
    },
    value: async <K extends (typeof resolver.keys)[number]>(
      key: K,
      context?: Parameters<typeof resolver.value>[1],
    ) => {
      if (key === "operatorLogins") {
        unavailableFlags.delete("delivery-operator-logins");
        operatorSourceFailed = false;
      }
      const resolved = await resolver.value(key, context);
      if (
        key === "operatorLogins" &&
        (operatorSourceFailed ||
          unavailableFlags.has("delivery-operator-logins"))
      ) {
        throw operatorLoginsUnavailableError();
      }
      return resolved;
    },
  };
}
/** Operational bounds the record enforces at admission; typed configuration, never literals. */
export type DeliveryPolicy = {
  executorConcurrency: () => Promise<number>;
  leaseSeconds: () => Promise<number>;
};
export type RuntimeConfig = {
  publicOrigin: string;
  machineCredentials: z.infer<typeof MachineCredentialSchema>[];
  writesEnabled: () => Promise<boolean>;
  enabledEnvironments: () => Promise<string[]>;
  operatorLogins: () => Promise<string[]>;
  trustedProxyAddresses: () => Promise<string[]>;
};
