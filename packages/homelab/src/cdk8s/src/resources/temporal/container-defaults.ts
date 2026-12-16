import { Size } from "cdk8s";
import { Cpu, SeccompProfileType } from "cdk8s-plus-31";

export function temporalUtilityContainerDefaults() {
  return {
    securityContext: {
      user: 1000,
      group: 1000,
      ensureNonRoot: true,
      readOnlyRootFilesystem: false,
      seccompProfile: { type: SeccompProfileType.RUNTIME_DEFAULT },
    },
    resources: {
      cpu: {
        request: Cpu.millis(50),
        limit: Cpu.millis(250),
      },
      memory: {
        request: Size.mebibytes(64),
        limit: Size.mebibytes(256),
      },
    },
  };
}
