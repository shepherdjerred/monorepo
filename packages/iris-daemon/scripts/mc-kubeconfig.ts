import { z } from "zod";
import { MC_KUBE_CONTEXT } from "#src/node/gates/mc-host-env.ts";

/** In the API server's certificate, and reachable from `jobs` over the tailnet. */
const SERVER = "https://torvalds:6443";
const NAMESPACE = "mc-sandbox";
export const MC_SERVICE_ACCOUNT = "mc-harness";
export const MC_SERVICE_ACCOUNT_USER = `system:serviceaccount:${NAMESPACE}:${MC_SERVICE_ACCOUNT}`;
/** MC_HARNESS_TOKEN_ANCHOR in packages/homelab's mc-sandbox chart. */
const TOKEN_ANCHOR = "mc-harness-remote-token-anchor";
export const DEFAULT_TOKEN_DAYS = 30;
const MAX_TOKEN_DAYS = 90;

export const TokenRequestSchema = z.object({
  status: z.object({
    token: z.string().min(1),
    expirationTimestamp: z.iso.datetime(),
  }),
});

export function parseTokenDays(raw: string | undefined): number {
  return raw === undefined
    ? DEFAULT_TOKEN_DAYS
    : z.coerce.number().int().min(1).max(MAX_TOKEN_DAYS).parse(raw);
}

/** Requests an expiring token, bound to the anchor Secret so it can be revoked. */
export function createTokenArgs(context: string, days: number): string[] {
  return [
    "kubectl",
    "--context",
    context,
    "-n",
    NAMESPACE,
    "create",
    "token",
    MC_SERVICE_ACCOUNT,
    `--duration=${String(days * 24)}h`,
    "--bound-object-kind=Secret",
    `--bound-object-name=${TOKEN_ANCHOR}`,
    "-o",
    "json",
  ];
}

/** The cluster CA is public and published to every namespace. */
export function clusterCaArgs(context: string): string[] {
  return [
    "kubectl",
    "--context",
    context,
    "-n",
    NAMESPACE,
    "get",
    "configmap",
    "kube-root-ca.crt",
    "-o",
    String.raw`jsonpath={.data.ca\.crt}`,
  ];
}

/** A kubeconfig (JSON is YAML) holding this one identity and nothing else. */
export function renderMcKubeconfig(options: {
  readonly ca: string;
  readonly token: string;
}): string {
  const cluster = "torvalds";
  return `${JSON.stringify(
    {
      apiVersion: "v1",
      kind: "Config",
      clusters: [
        {
          name: cluster,
          cluster: {
            server: SERVER,
            "certificate-authority-data": Buffer.from(options.ca).toString(
              "base64",
            ),
          },
        },
      ],
      users: [{ name: MC_SERVICE_ACCOUNT, user: { token: options.token } }],
      contexts: [
        {
          name: MC_KUBE_CONTEXT,
          context: { cluster, user: MC_SERVICE_ACCOUNT, namespace: NAMESPACE },
        },
      ],
      "current-context": MC_KUBE_CONTEXT,
    },
    null,
    2,
  )}\n`;
}
