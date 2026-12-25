import type { Chart } from "cdk8s";
import { Size } from "cdk8s";
import {
  Cpu,
  DeploymentStrategy,
  EmptyDirMedium,
  EnvValue,
  Secret,
  Volume,
} from "cdk8s-plus-31";
import { restrictedContainer } from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import { BROWSER_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import {
  bunServerEnv,
  errorsEnv,
  flagsEnv,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import { FirstPartyWebService } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/web-service.ts";
import {
  NET_ADMIN_FIREWALL_RESOURCES,
  netAdminFirewallSecurityContext,
} from "@shepherdjerred/homelab/cdk8s/src/misc/net-admin-firewall.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { tailnetService } from "homelab/src/platform-model.ts";
import { firstPartyImageRecipe } from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import {
  BROWSER_FIREWALL_SCRIPT,
  createBrowserNetworkPolicies,
} from "./network-policy.ts";

/**
 * Activation gate. While it is false the chart publishes an inactive marker
 * and the root renders no Argo Application, so nothing deploys. Activating the
 * service is a reviewed change of its own: run `toolkit service activate browser`.
 */
export const BROWSER_ACTIVE = true;

export function isBrowserActive(): boolean {
  return BROWSER_ACTIVE;
}

/** 1Password item in Homelab (Kubernetes) holding scoped BROWSER_TOKEN_* values. */
export const BROWSER_VAULT_ITEM = "browser";

const ANTI_CAPTCHA_VAULT_ITEM = "xopb2rmxjbgsxcl6vbq6yu2e24";
const EXTENSION_ROOT = "/opt/browser-extensions";
const BROWSER_UID = 1000;

function buildBrowserContainers(chart: Chart) {
  const authItem = onePasswordSecret(
    chart,
    "browser-auth-1p",
    BROWSER_VAULT_ITEM,
  );
  const authSecret = Secret.fromSecretName(
    chart,
    "browser-auth-secret",
    authItem.name,
  );
  const antiCaptchaItem = onePasswordSecret(
    chart,
    "browser-anti-captcha-1p",
    ANTI_CAPTCHA_VAULT_ITEM,
  );
  const antiCaptchaSecret = Secret.fromSecretName(
    chart,
    "browser-anti-captcha-secret",
    antiCaptchaItem.name,
  );
  const tokenEnv = (key: string) =>
    EnvValue.fromSecretValue({ secret: authSecret, key });

  return {
    init: [
      {
        name: "install-browser-firewall",
        image: firstPartyImageRecipe("browser"),
        command: ["/bin/sh", "-c"],
        args: [BROWSER_FIREWALL_SCRIPT],
        securityContext: netAdminFirewallSecurityContext(true),
        resources: NET_ADMIN_FIREWALL_RESOURCES,
      },
      {
        name: "install-extensions",
        image: firstPartyImageRecipe("browser"),
        command: ["bun", "src/server/setup-cli.ts"],
        args: ["--extensions-only", "--extensions-dir", EXTENSION_ROOT],
        securityContext: restrictedContainer(BROWSER_UID),
        envVariables: {
          ANTI_CAPTCHA_API_KEY: EnvValue.fromSecretValue({
            secret: antiCaptchaSecret,
            key: "credential",
          }),
          BROWSER_REQUIRE_ANTI_CAPTCHA: EnvValue.fromValue("1"),
          HOME: EnvValue.fromValue(EXTENSION_ROOT),
          TMPDIR: EnvValue.fromValue(EXTENSION_ROOT),
        },
        resources: {
          cpu: { request: Cpu.millis(50), limit: Cpu.millis(500) },
          memory: {
            request: Size.mebibytes(64),
            limit: Size.mebibytes(256),
          },
        },
      },
    ],
    server: {
      image: firstPartyImageRecipe("browser"),
      securityContext: restrictedContainer(BROWSER_UID),
      resources: {
        cpu: { request: Cpu.millis(250), limit: Cpu.millis(2000) },
        // An open profile holds about 380 MiB, and up to eight stay open.
        memory: { request: Size.gibibytes(1), limit: Size.gibibytes(6) },
      },
      envVariables: {
        ...bunServerEnv(BROWSER_ENDPOINT.port),
        ENVIRONMENT: EnvValue.fromValue("production"),
        ...flagsEnv({ deployment: "browser/prod" }),
        ...errorsEnv({
          projectId: 50,
          publicKey: "15af27e020e8f65b0fce1eb828ba9c33",
        }),
        BROWSER_HOST_NAME: EnvValue.fromValue("browser-cluster"),
        BROWSER_DATA_DIR: EnvValue.fromValue("/data"),
        BROWSER_EXTENSIONS_DIR: EnvValue.fromValue(EXTENSION_ROOT),
        BROWSER_BINARIES_DIR: EnvValue.fromValue("/ms-playwright"),
        BROWSER_TOKEN_STREAMBOT: tokenEnv("BROWSER_TOKEN_STREAMBOT"),
        BROWSER_TOKEN_TEMPORAL: tokenEnv("BROWSER_TOKEN_TEMPORAL"),
        BROWSER_TOKEN_MEDIA: tokenEnv("BROWSER_TOKEN_MEDIA"),
        BROWSER_TOKEN_BAZARR: tokenEnv("BROWSER_TOKEN_BAZARR"),
        BROWSER_TOKEN_HUB: tokenEnv("BROWSER_TOKEN_HUB"),
        BROWSER_TOKEN_DEVICE: tokenEnv("BROWSER_TOKEN_DEVICE"),
      },
    },
  };
}

export function createBrowserDeployment(chart: Chart) {
  const firewallRunVolume = Volume.fromEmptyDir(
    chart,
    "browser-firewall-run",
    "firewall-run",
  );
  const extensionsVolume = Volume.fromEmptyDir(
    chart,
    "browser-extensions",
    "extensions",
  );
  const shmVolume = Volume.fromEmptyDir(chart, "browser-shm", "shm", {
    medium: EmptyDirMedium.MEMORY,
    sizeLimit: Size.gibibytes(2),
  });

  const service = new FirstPartyWebService(chart, "browser-web-service", {
    name: BROWSER_ENDPOINT.app,
    port: BROWSER_ENDPOINT.port,
    probes: {
      live: "/healthz",
      ready: "/readyz",
      startup: { failureThreshold: 24 },
    },
    deployment: {
      strategy: DeploymentStrategy.recreate(),
      automountServiceAccountToken: false,
      // The pause process reaps the helper processes that Chromium orphans.
      shareProcessNamespace: true,
      securityContext: {
        fsGroup: BROWSER_UID,
        ensureNonRoot: false,
      },
      podMetadata: {
        labels: { app: BROWSER_ENDPOINT.app },
        annotations: {
          "ci.sjer.red/pod-security-enforcement": "privileged",
        },
      },
    },
    data: {
      id: "browser-data",
      storage: Size.gibibytes(10),
      path: "/data",
    },
    containers: () => buildBrowserContainers(chart),
    serviceName: BROWSER_ENDPOINT.service,
    tailscale: {
      probePath: "/readyz",
      hosts: [
        {
          id: "browser-ingress",
          host: tailnetService("browser"),
        },
      ],
    },
    policies: createBrowserNetworkPolicies(),
  });

  const firewallInit = service.deployment.initContainers[0];
  const extensionsInit = service.deployment.initContainers[1];
  const serverContainer = service.deployment.containers[0];
  if (
    firewallInit === undefined ||
    extensionsInit === undefined ||
    serverContainer === undefined
  ) {
    throw new Error(
      "Expected browser firewall, extensions, and server containers",
    );
  }
  firewallInit.mount("/run", firewallRunVolume);
  extensionsInit.mount(EXTENSION_ROOT, extensionsVolume);
  // Chromium writes each extension's rule index into its directory. On a
  // read-only mount the load fails and the browser waits on an error dialog.
  serverContainer.mount(EXTENSION_ROOT, extensionsVolume);
  serverContainer.mount("/dev/shm", shmVolume);

  return service;
}
