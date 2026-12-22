import { Duration, Size } from "cdk8s";
import { Cpu, EnvValue, type ISecret, Probe } from "cdk8s-plus-31";
import { restrictedContainer } from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import type { FirstPartySidecarContainer } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/web-service.ts";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";

export const TAILSCALE_SIDECAR_HEALTH_PORT = 9002;

export type UserspaceTailscaleSidecarOptions = {
  readonly uid: number;
  readonly authSecret: ISecret;
  readonly hostname: string;
  readonly kubeSecretName: string;
  readonly tags: string;
  readonly extraArgs?: string | undefined;
  readonly extraEnv?: Record<string, EnvValue> | undefined;
};

/**
 * Userspace `tailscale/tailscale` sidecar authenticated with a Tailscale OAuth
 * client secret and backed by a namespace-local Kubernetes state Secret.
 */
export function userspaceTailscaleSidecar(
  options: UserspaceTailscaleSidecarOptions,
): FirstPartySidecarContainer {
  const oauthSecretRef = ["$(TS_OAUTH_CLIENT_", "SECRET)"].join("");
  return {
    name: "tailscale",
    image: `ghcr.io/tailscale/tailscale:${versions["tailscale/tailscale"]}`,
    securityContext: restrictedContainer(options.uid),
    resources: {
      cpu: { request: Cpu.millis(25), limit: Cpu.millis(250) },
      memory: { request: Size.mebibytes(64), limit: Size.mebibytes(256) },
    },
    ports: [{ name: "ts-health", number: TAILSCALE_SIDECAR_HEALTH_PORT }],
    startup: Probe.fromHttpGet("/healthz", {
      port: TAILSCALE_SIDECAR_HEALTH_PORT,
      periodSeconds: Duration.seconds(5),
      failureThreshold: 36,
    }),
    readiness: Probe.fromHttpGet("/healthz", {
      port: TAILSCALE_SIDECAR_HEALTH_PORT,
      periodSeconds: Duration.seconds(10),
      failureThreshold: 3,
    }),
    envVariables: {
      HOME: EnvValue.fromValue("/tmp"),
      XDG_CACHE_HOME: EnvValue.fromValue("/tmp"),
      TS_USERSPACE: EnvValue.fromValue("true"),
      TS_AUTH_ONCE: EnvValue.fromValue("true"),
      TS_HOSTNAME: EnvValue.fromValue(options.hostname),
      TS_KUBE_SECRET: EnvValue.fromValue(options.kubeSecretName),
      TS_SOCKET: EnvValue.fromValue("/tmp/tailscaled.sock"),
      TS_STATE_DIR: EnvValue.fromValue("/tmp/ts-state"),
      ...options.extraEnv,
      TS_ADVERTISE_TAGS: EnvValue.fromValue(options.tags),
      TS_EXTRA_ARGS: EnvValue.fromValue(
        options.extraArgs ?? `--advertise-tags=${options.tags}`,
      ),
      TS_ENABLE_HEALTH_CHECK: EnvValue.fromValue("true"),
      TS_LOCAL_ADDR_PORT: EnvValue.fromValue(
        `0.0.0.0:${String(TAILSCALE_SIDECAR_HEALTH_PORT)}`,
      ),
      TS_OAUTH_CLIENT_SECRET: EnvValue.fromSecretValue({
        secret: options.authSecret,
        key: "client_secret",
      }),
      TS_AUTHKEY: EnvValue.fromValue(
        `${oauthSecretRef}?ephemeral=false&preauthorized=true`,
      ),
    },
  };
}
