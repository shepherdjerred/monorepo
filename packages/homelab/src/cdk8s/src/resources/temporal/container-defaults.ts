import { Size } from "cdk8s";
import { Cpu } from "cdk8s-plus-31";
import { restrictedContainer } from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";

export function temporalUtilityContainerDefaults() {
  return {
    securityContext: {
      ...restrictedContainer(1000),
      readOnlyRootFilesystem: false,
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
