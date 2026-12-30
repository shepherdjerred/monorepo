import { EnvValue, type ISecret } from "cdk8s-plus-31";
import type { Construct } from "constructs";
import type { flagDeployments } from "@shepherdjerred/feature-flags/deployments.ts";
import { consumedBucket, platformModel } from "homelab/src/platform-model.ts";
import type { EnvVar } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import type { OnePasswordItem } from "@shepherdjerred/homelab/cdk8s/generated/imports/onepassword.com.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { OTLP_GATEWAY_BASE_URL } from "@shepherdjerred/homelab/cdk8s/src/misc/otlp.ts";
import {
  ERRORS_INGEST_ENDPOINT,
  FLAGS_EVALUATION_ENDPOINT,
  FLAGS_MANAGEMENT_ENDPOINT,
} from "./endpoint.ts";

/**
 * Environment blocks every first-party workload repeats: the feature-flag
 * client bootstrap, the trace exporter, Bugsink error reporting and the shared
 * SeaweedFS S3 credentials.
 *
 * A container's environment renders as a list in the order its variables were
 * declared, so the order of the keys each preset returns is part of what it
 * renders. Where the existing workloads disagree on that order the preset takes
 * it as a parameter instead of picking a winner: adopting a preset must not
 * change a rendered manifest. Converging the dialects is a separate,
 * per-service change.
 */

/**
 * The environment of a Bun server in a read-only-root container: `HOME` points
 * at the writable emptyDir because Bun writes runtime state under it, and the
 * server listens on every interface at `port`.
 */
export function bunServerEnv(port: number): Record<string, EnvValue> {
  return {
    HOME: EnvValue.fromValue("/tmp"),
    HOST: EnvValue.fromValue("0.0.0.0"),
    PORT: EnvValue.fromValue(String(port)),
  };
}

/** First-party Flags's in-cluster credentialless evaluation endpoint. */
export const FLAGS_EVALUATION_URL = FLAGS_EVALUATION_ENDPOINT.url;

/** First-party Flags's in-cluster authenticated management endpoint. */
export const FLAGS_MANAGEMENT_URL = FLAGS_MANAGEMENT_ENDPOINT.url;

export type FlagDeploymentId = (typeof flagDeployments)[number]["id"];

/**
 * Bootstrap for the first-party Flags client: `FEATURE_FLAGS_MODE=flags`
 * followed by the deployment document id, evaluation URL and snapshot
 * transport (`trpc`: the `evaluation.snapshot` procedure). These cannot come
 * from a flag.
 */
export function flagsEnv(props: {
  deployment: FlagDeploymentId;
}): Record<string, EnvValue> {
  return {
    FEATURE_FLAGS_MODE: EnvValue.fromValue("flags"),
    FLAGS_DEPLOYMENT: EnvValue.fromValue(props.deployment),
    FLAGS_URL: EnvValue.fromValue(FLAGS_EVALUATION_URL),
    FLAGS_TRANSPORT: EnvValue.fromValue("trpc"),
  };
}

/**
 * `flagsEnv` as raw container `env` entries, for workloads that build their
 * Pods from the generated Kubernetes imports instead of cdk8s-plus (Storm
 * forum).
 */
export function flagsEnvVars(props: {
  deployment: FlagDeploymentId;
}): EnvVar[] {
  return Object.entries(flagsEnv(props)).map(([name, value]) => {
    const literal: unknown = value.value;
    if (typeof literal !== "string") {
      throw new TypeError(`flagsEnv ${name} is not a literal value`);
    }
    return { name, value: literal };
  });
}

/**
 * Canonical OpenTelemetry OTLP/HTTP environment targeting the in-cluster
 * Alloy gateway (`http://alloy-gateway.alloy-gateway.svc.cluster.local:4318`).
 */
export function otelEnv(serviceName: string): Record<string, EnvValue> {
  return {
    OTEL_EXPORTER_OTLP_ENDPOINT: EnvValue.fromValue(OTLP_GATEWAY_BASE_URL),
    OTEL_SERVICE_NAME: EnvValue.fromValue(serviceName),
  };
}

/**
 * The trace exporter for the `TELEMETRY_*` dialect: tracing on, spans sent to
 * the in-cluster OTLP gateway.
 *
 * Also emits canonical `OTEL_EXPORTER_OTLP_ENDPOINT` (and `OTEL_SERVICE_NAME`
 * when provided) so services converge onto standard OTel env variables while
 * legacy `OTLP_ENDPOINT` / `TELEMETRY_SERVICE_NAME` readers keep working.
 */
export function telemetryEnv(
  props: { serviceName?: string; serviceNameFirst?: boolean } = {},
): Record<string, EnvValue> {
  const enabled = { TELEMETRY_ENABLED: EnvValue.fromValue("true") };
  const endpoint = {
    OTLP_ENDPOINT: EnvValue.fromValue(OTLP_GATEWAY_BASE_URL),
    OTEL_EXPORTER_OTLP_ENDPOINT: EnvValue.fromValue(OTLP_GATEWAY_BASE_URL),
  };
  if (props.serviceName === undefined) return { ...enabled, ...endpoint };
  const serviceName = {
    TELEMETRY_SERVICE_NAME: EnvValue.fromValue(props.serviceName),
    OTEL_SERVICE_NAME: EnvValue.fromValue(props.serviceName),
  };
  return props.serviceNameFirst === true
    ? { ...enabled, ...serviceName, ...endpoint }
    : { ...enabled, ...endpoint, ...serviceName };
}

/** Construct an in-cluster first-party Errors DSN targeting `errors-ingest`. */
export function inClusterErrorsDsn(
  projectId: number,
  publicKey: string,
): string {
  return `http://${publicKey}@${ERRORS_INGEST_ENDPOINT.host}:${String(ERRORS_INGEST_ENDPOINT.port)}/${String(projectId)}`;
}

/**
 * Canonical first-party Errors DSN helper (`ERRORS_DSN`), preserving
 * `BUGSINK_DSN` as a backward-compatible alias during rollout.
 *
 * Accepts either a canonical `{ projectId, publicKey }` pair (preferred for
 * non-secret in-cluster DSNs) or a Kubernetes `ISecret` carrying `BUGSINK_DSN`.
 */
export function errorsEnv(
  source: ISecret | { projectId: number; publicKey: string } | string,
  report?: { environment: string; release: string },
): Record<string, EnvValue> {
  const value =
    typeof source === "string"
      ? EnvValue.fromValue(source)
      : "projectId" in source
        ? EnvValue.fromValue(
            inClusterErrorsDsn(source.projectId, source.publicKey),
          )
        : EnvValue.fromSecretValue({ secret: source, key: "BUGSINK_DSN" });
  const dsn = {
    ERRORS_DSN: value,
    BUGSINK_DSN: value,
  };
  if (report === undefined) return dsn;
  return {
    BUGSINK_ENABLED: EnvValue.fromValue("true"),
    ...dsn,
    BUGSINK_ENVIRONMENT: EnvValue.fromValue(report.environment),
    BUGSINK_RELEASE: EnvValue.fromValue(report.release),
  };
}

/**
 * Legacy alias for `errorsEnv` retaining exact `BUGSINK_DSN`-only output for
 * existing callers until migrated.
 */
export function bugsinkEnv(
  secret: ISecret,
  report?: { environment: string; release: string },
): Record<string, EnvValue> {
  const dsn = {
    BUGSINK_DSN: EnvValue.fromSecretValue({ secret, key: "BUGSINK_DSN" }),
  };
  if (report === undefined) return dsn;
  return {
    BUGSINK_ENABLED: EnvValue.fromValue("true"),
    ...dsn,
    BUGSINK_ENVIRONMENT: EnvValue.fromValue(report.environment),
    BUGSINK_RELEASE: EnvValue.fromValue(report.release),
  };
}

/** The 1Password item holding the shared SeaweedFS S3 access key pair. */
const SEAWEEDFS_S3_ITEM_ID = "vet52jaeh75chsalu6lulugium";

/**
 * The shared SeaweedFS S3 gateway and the access key pair first-party
 * workloads use against it.
 *
 * Kubernetes cannot reference a Secret across namespaces, so each consumer
 * mirrors the same 1Password item into its own namespace with `item` and reads
 * it with `credentialsEnv`.
 */
export const seaweedfsS3 = {
  /** The in-cluster S3 endpoint; clients must use path-style addressing. */
  endpoint: platformModel.seaweedfs.s3InClusterEndpoint,

  /** SeaweedFS ignores the region, but AWS SDKs refuse to sign without one. */
  region: "us-east-1",

  /**
   * The variable that names a bucket, with the bucket the platform model
   * declares for it: the one `namespace` consumes, or without a namespace the
   * one every consumer of `env` shares.
   */
  bucketEnv(env: string, namespace?: string): Record<string, EnvValue> {
    return {
      [env]: EnvValue.fromValue(
        consumedBucket(namespace === undefined ? { env } : { env, namespace }),
      ),
    };
  },

  /**
   * Mirror the credentials item into the scope's namespace (or `namespace` when
   * rendering into a root chart). `name` sets the resulting Secret's name;
   * without it cdk8s derives one from `id`.
   */
  item(
    scope: Construct,
    id: string,
    name?: string,
    namespace?: string,
  ): OnePasswordItem {
    return onePasswordSecret(
      scope,
      id,
      SEAWEEDFS_S3_ITEM_ID,
      name === undefined && namespace === undefined
        ? undefined
        : {
            ...(name === undefined ? {} : { name }),
            ...(namespace === undefined ? {} : { namespace }),
          },
    );
  },

  /**
   * The item's `SEAWEEDFS_*` fields under the `AWS_*` names every S3 client
   * reads.
   */
  credentialsEnv(secret: ISecret): Record<string, EnvValue> {
    return {
      AWS_ACCESS_KEY_ID: EnvValue.fromSecretValue({
        secret,
        key: "SEAWEEDFS_ACCESS_KEY_ID",
      }),
      AWS_SECRET_ACCESS_KEY: EnvValue.fromSecretValue({
        secret,
        key: "SEAWEEDFS_SECRET_ACCESS_KEY",
      }),
    };
  },
};
