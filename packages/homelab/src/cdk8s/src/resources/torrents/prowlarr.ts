import type { Chart } from "cdk8s";
import { Cpu } from "cdk8s-plus-31";
import { tailnetService } from "homelab/src/platform-model.ts";
import { Size } from "cdk8s";
import { LinuxServerApp } from "@shepherdjerred/homelab/cdk8s/src/misc/third-party/linuxserver-app.ts";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { mediaAppEgress } from "@shepherdjerred/homelab/cdk8s/src/resources/torrents/media-app-egress.ts";

export function createProwlarrDeployment(chart: Chart) {
  new LinuxServerApp(chart, "prowlarr-app", {
    name: "prowlarr",
    image: `ghcr.io/linuxserver/prowlarr:${versions["linuxserver/prowlarr"]}`,
    port: 9696,
    fsGroup: false,
    claims: [
      {
        claim: "prowlarr-pvc",
        volumeId: "prowlarr-volume",
        storage: Size.gibibytes(8),
        path: "/config",
      },
    ],
    resources: {
      cpu: { request: Cpu.millis(25) },
      memory: { request: Size.mebibytes(256) },
    },
    tailscale: { host: tailnetService("prowlarr") },
    policies: [
      {
        name: "prowlarr-egress-netpol",
        selects: "app",
        egress: mediaAppEgress(),
      },
    ],
  });
}
