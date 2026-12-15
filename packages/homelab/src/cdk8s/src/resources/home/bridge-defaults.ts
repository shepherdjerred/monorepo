import { Duration, Size } from "cdk8s";
import { Cpu, Probe } from "cdk8s-plus-31";

/** Shared TCP probe and resource sizing for lightweight Home Assistant bridges. */
export function tcpBridgeProbesAndResources(port: number) {
  return {
    startup: Probe.fromTcpSocket({
      port,
      periodSeconds: Duration.seconds(5),
      failureThreshold: 24,
    }),
    liveness: Probe.fromTcpSocket({
      port,
      periodSeconds: Duration.seconds(30),
      failureThreshold: 3,
    }),
    resources: {
      cpu: {
        request: Cpu.millis(50),
        limit: Cpu.millis(500),
      },
      memory: {
        request: Size.mebibytes(128),
        limit: Size.mebibytes(512),
      },
    },
  };
}
