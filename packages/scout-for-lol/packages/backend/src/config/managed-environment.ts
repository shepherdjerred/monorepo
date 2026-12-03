import { parseFlagsDeployment } from "@shepherdjerred/feature-flags/config/schema.ts";
import { managedBooleanDefault } from "@shepherdjerred/feature-flags/managed-flag-inventory.ts";

export const EVIDENCE_RECOVERY_FLAG = "scout-evidence-recovery-enabled";

/** The stage whose managed defaults a Scout process starts from. */
export function managedEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
): "prod" | "beta" {
  const deploymentStage =
    environment["FLAGS_DEPLOYMENT"] === undefined
      ? undefined
      : parseFlagsDeployment(environment["FLAGS_DEPLOYMENT"])?.stage;
  return (deploymentStage ?? environment["ENVIRONMENT"]) === "prod"
    ? "prod"
    : "beta";
}

/**
 * The evidence-recovery value a process uses when no flag answers: the managed
 * inventory's default for its environment (on in beta, off in prod).
 */
export function evidenceRecoveryDefault(
  environment: Readonly<Record<string, string | undefined>>,
): boolean {
  return managedBooleanDefault(
    EVIDENCE_RECOVERY_FLAG,
    managedEnvironment(environment),
  );
}
