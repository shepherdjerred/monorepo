import { Size } from "cdk8s";
import { Cpu } from "cdk8s-plus-31";

export function smallConsoleResources() {
  return {
    cpu: { request: Cpu.millis(25), limit: Cpu.millis(250) },
    memory: { request: Size.mebibytes(64), limit: Size.mebibytes(256) },
  };
}
