import { firstPartyImageRecipe } from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { tailnetService } from "homelab/src/platform-model.ts";
import {
  Cpu,
  Deployment,
  DeploymentStrategy,
  EnvValue,
  SeccompProfileType,
  Service,
} from "cdk8s-plus-31";
import { Size, type Chart } from "cdk8s";
import {
  withCommonProps,
  setRevisionHistoryLimit,
} from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import { TailscaleIngress } from "@shepherdjerred/homelab/cdk8s/src/misc/tailscale.ts";

export function createRedlibDeployment(chart: Chart) {
  const redlibDeployment = new Deployment(chart, "redlib", {
    replicas: 1,
    strategy: DeploymentStrategy.recreate(),
  });

  redlibDeployment.addContainer(
    withCommonProps({
      resources: {
        cpu: { request: Cpu.millis(10) },
        memory: { request: Size.mebibytes(64) },
      },
      image: firstPartyImageRecipe("redlib"),
      envVariables: {
        REDLIB_DEFAULT_THEME: EnvValue.fromValue("system"),
        REDLIB_DEFAULT_LAYOUT: EnvValue.fromValue("card"),
        REDLIB_DEFAULT_WIDE: EnvValue.fromValue("on"),
        REDLIB_DEFAULT_USE_HLS: EnvValue.fromValue("on"),
        REDLIB_DEFAULT_AUTOPLAY_VIDEOS: EnvValue.fromValue("off"),
      },
      securityContext: {
        readOnlyRootFilesystem: true,
        user: 1000,
        group: 1000,
        seccompProfile: { type: SeccompProfileType.RUNTIME_DEFAULT },
      },
      portNumber: 8080,
    }),
  );

  setRevisionHistoryLimit(redlibDeployment);

  const service = new Service(chart, "redlib-service", {
    selector: redlibDeployment,
    ports: [{ port: 8080 }],
  });

  new TailscaleIngress(chart, "redlib-tailscale-ingress", {
    service,
    host: tailnetService("redlib"),
    // "/" proxies Reddit's front page, so it fails whenever Reddit refuses
    // the instance (it now answers 403, which redlib renders as 404). The
    // settings page is served locally and proves the process is up; Delivery
    // acceptance uses the same path.
    probePath: "/settings",
  });
}
