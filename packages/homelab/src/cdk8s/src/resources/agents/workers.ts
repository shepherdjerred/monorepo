import type { Chart } from "cdk8s";
import { ConfigMap, type Container, Secret, Volume } from "cdk8s-plus-31";
import {
  platformDefinitions,
  tailnetFqdn,
} from "homelab/src/platform-model.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";

const WORKER_SSH_VAULT_ITEM_ID = "roqx2q3s522myjt7mc22e2xzem";
const KEY_DIR = "/etc/agents/worker-ssh-key";
const KNOWN_HOSTS_DIR = "/etc/agents/worker-known-hosts";
const KEY_FILE = "id_ed25519";
const KNOWN_HOSTS_FILE = "known_hosts";

const { agentWorkers } = platformDefinitions().model;

/** `HERDR_RUNTIME_WORKERS`, parsed by packages/agents. */
export const HERDR_RUNTIME_WORKERS = JSON.stringify(
  agentWorkers.map(
    ({ host, machineId, user, sshPort, platform, repoRoot }) => ({
      id: host,
      machineId,
      host: tailnetFqdn(host),
      user,
      port: sshPort,
      platform,
      repoRoot,
      identityFile: `${KEY_DIR}/${KEY_FILE}`,
      knownHostsFile: `${KNOWN_HOSTS_DIR}/${KNOWN_HOSTS_FILE}`,
    }),
  ),
);

const KNOWN_HOSTS = agentWorkers
  .map(({ host, sshPort, hostKey }) => {
    const name = tailnetFqdn(host);
    const entry = sshPort === 22 ? name : `[${name}]:${String(sshPort)}`;
    return `${entry} ${hostKey}\n`;
  })
  .join("");

/** Mount the dispatcher key and pinned host keys into one container only. */
export function mountWorkerSsh(chart: Chart, container: Container): void {
  const item = onePasswordSecret(
    chart,
    "agents-worker-ssh-1p",
    WORKER_SSH_VAULT_ITEM_ID,
  );
  container.mount(
    KEY_DIR,
    Volume.fromSecret(
      chart,
      "agents-worker-ssh-key-volume",
      Secret.fromSecretName(chart, "agents-worker-ssh-secret", item.name),
      {
        name: "worker-ssh-key",
        items: { "ssh-private-key": { path: KEY_FILE } },
        // Root-owned and group-readable through fsGroup, so ssh skips its
        // owner-only mode check, which applies to files the caller owns.
        defaultMode: 0o440,
      },
    ),
    { readOnly: true },
  );
  container.mount(
    KNOWN_HOSTS_DIR,
    Volume.fromConfigMap(
      chart,
      "agents-worker-known-hosts-volume",
      new ConfigMap(chart, "agents-worker-known-hosts", {
        data: { [KNOWN_HOSTS_FILE]: KNOWN_HOSTS },
      }),
      { name: "worker-known-hosts" },
    ),
    { readOnly: true },
  );
}
