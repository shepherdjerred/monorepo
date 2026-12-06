import { temporalMetricsAddressEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/telemetry.ts";
import { temporalAddressEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/address.ts";
import { EnvValue, type ISecret } from "cdk8s-plus-31";
import {
  telemetryEnv,
  bugsinkEnv,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";

export type TemporalRuntimeRole =
  | "billing"
  | "control"
  | "home"
  | "reports"
  | "infra"
  | "repo"
  | "scout";

export function temporalRuntimeEnv(
  serverServiceName: string,
  secret: ISecret,
  role: TemporalRuntimeRole,
  serviceName: string,
): Record<string, EnvValue> {
  return {
    ...temporalAddressEnv(serverServiceName),
    TEMPORAL_NAMESPACE: EnvValue.fromValue("prod"),
    ...temporalMetricsAddressEnv(),
    TEMPORAL_WORKER_ROLE: EnvValue.fromValue(role),
    ENVIRONMENT: EnvValue.fromValue("production"),
    ...telemetryEnv({ serviceName }),
    ...bugsinkEnv(secret),
  };
}
