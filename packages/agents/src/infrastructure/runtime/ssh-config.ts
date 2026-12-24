import { chmod, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { RuntimeWorkerConfig } from "#domain/execution-runtime.ts";

const SAFE_HOST_ALIAS_PATTERN = /^[\w.-]+$/u;
const SAFE_SSH_TOKEN_PATTERN = /^[^\s"'`;$|&<>\\]+$/u;
const SAFE_PROXY_HOST_PORT_PATTERN =
  /^(?:[\w.-]+|\[[0-9A-Fa-f:]+\]):([1-9]\d{0,4})$/u;

export type RuntimeSshConfigOptions = {
  readonly socks5Proxy?: string | undefined;
};

function hasControlChar(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.codePointAt(index);
    if (code === undefined) continue;
    if (code === 0x7f || code <= 0x1f) {
      return true;
    }
  }
  return false;
}

function assertNoControlChars(value: string, field: string): void {
  if (hasControlChar(value)) {
    throw new Error(`SSH config ${field} contains disallowed control chars`);
  }
}

function assertSafeHostAlias(id: string): string {
  assertNoControlChars(id, "worker.id");
  if (!SAFE_HOST_ALIAS_PATTERN.test(id)) {
    throw new Error(`SSH config worker.id is not a safe Host alias: ${id}`);
  }
  return id;
}

function assertSafeToken(value: string, field: string): string {
  assertNoControlChars(value, field);
  if (value.length === 0 || !SAFE_SSH_TOKEN_PATTERN.test(value)) {
    throw new Error(`SSH config ${field} contains disallowed characters`);
  }
  return value;
}

function assertSafePath(value: string, field: string): string {
  assertNoControlChars(value, field);
  if (value.length === 0 || value.includes('"')) {
    throw new Error(`SSH config ${field} must be a safe non-empty path`);
  }
  return /\s/u.test(value) ? `"${value}"` : value;
}

function assertSafeSocks5Proxy(proxy: string): string {
  assertNoControlChars(proxy, "socks5Proxy");
  const match = SAFE_PROXY_HOST_PORT_PATTERN.exec(proxy);
  if (match === null) {
    throw new Error(`SSH config socks5Proxy must be host:port: ${proxy}`);
  }
  const port = Number.parseInt(match[1] ?? "", 10);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`SSH config socks5Proxy port out of range: ${proxy}`);
  }
  return proxy;
}

function assertValidPort(port: number): number {
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`SSH config worker.port out of range: ${String(port)}`);
  }
  return port;
}

function renderHostBlock(
  worker: RuntimeWorkerConfig,
  socks5Proxy: string | undefined,
): string {
  const alias = assertSafeHostAlias(worker.id);
  const host = assertSafeToken(worker.host, "worker.host");
  const user = assertSafeToken(worker.user, "worker.user");
  const port = assertValidPort(worker.port);

  const lines: string[] = [
    `Host ${alias}`,
    `  HostName ${host}`,
    `  User ${user}`,
    `  Port ${String(port)}`,
    "  BatchMode yes",
    "  ConnectTimeout 8",
    "  ServerAliveInterval 30",
    "  ServerAliveCountMax 2",
  ];

  if (worker.knownHostsFile === undefined) {
    lines.push("  StrictHostKeyChecking accept-new");
  } else {
    lines.push("  StrictHostKeyChecking yes");
    lines.push(
      `  UserKnownHostsFile ${assertSafePath(worker.knownHostsFile, "worker.knownHostsFile")}`,
    );
  }

  if (worker.identityFile !== undefined) {
    lines.push("  IdentitiesOnly yes");
    lines.push(
      `  IdentityFile ${assertSafePath(worker.identityFile, "worker.identityFile")}`,
    );
  }

  if (socks5Proxy !== undefined) {
    lines.push(`  ProxyCommand nc -X 5 -x ${socks5Proxy} %h %p`);
  }

  return lines.join("\n");
}

export function buildRuntimeSshConfig(
  workers: readonly RuntimeWorkerConfig[],
  options?: RuntimeSshConfigOptions,
): string {
  const socks5Proxy =
    options?.socks5Proxy === undefined || options.socks5Proxy.trim() === ""
      ? undefined
      : assertSafeSocks5Proxy(options.socks5Proxy.trim());
  const seenIds = new Set<string>();
  const blocks: string[] = [];
  for (const worker of workers) {
    if (seenIds.has(worker.id)) {
      throw new Error(`Duplicate SSH config worker.id: ${worker.id}`);
    }
    seenIds.add(worker.id);
    blocks.push(renderHostBlock(worker, socks5Proxy));
  }
  return blocks.length === 0 ? "" : `${blocks.join("\n\n")}\n`;
}

export async function writeRuntimeSshConfig(
  dir: string,
  workers: readonly RuntimeWorkerConfig[],
  options?: RuntimeSshConfigOptions,
): Promise<string> {
  const content = buildRuntimeSshConfig(workers, options);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  const configPath = path.join(dir, "config");
  await writeFile(configPath, content, { mode: 0o600 });
  await chmod(configPath, 0o600);
  return configPath;
}
