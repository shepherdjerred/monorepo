import { chmod, chown, mkdir, rm, stat } from "node:fs/promises";
import { ensureFileToken, ensureMasterKey } from "./crypto.ts";
import { createVaultWebApp } from "./routes-api.ts";
import {
  createFillSocketApp,
  createRequestSocketApp,
} from "./routes-sockets.ts";
import { VaultStore } from "./store.ts";
import { defaultVaultPaths, type VaultPaths } from "./types.ts";
import type { WebAuthnConfig } from "./webauthn.ts";

export type VaultServerOptions = {
  readonly paths?: VaultPaths | undefined;
  readonly rpID?: string | undefined;
  readonly expectedOrigin?: string | undefined;
  readonly operatorLogin?: string | undefined;
  readonly irisUrl?: string | undefined;
  readonly socketGroupGid?: number | undefined;
  readonly clientJsOverride?: string | undefined;
  readonly requireTailscaleHeader?: boolean | undefined;
  readonly allowInsecureLocalhost?: boolean | undefined;
};

export type RunningVaultServer = {
  readonly paths: VaultPaths;
  readonly store: VaultStore;
  readonly browserToken: string;
  readonly brokerToken: string;
  readonly stop: () => Promise<void>;
};

function resolveVaultRuntimeConfig(options: VaultServerOptions): {
  readonly webauthn: WebAuthnConfig;
  readonly irisUrl: string;
} {
  const rpID =
    options.rpID ?? Bun.env["IRIS_VAULT_RP_ID"] ?? "jobs.tailnet-1a49.ts.net";
  const expectedOrigin =
    options.expectedOrigin ??
    Bun.env["IRIS_VAULT_ORIGIN"] ??
    `https://${rpID}:8445`;
  const operatorLogin = (
    options.operatorLogin ??
    Bun.env["IRIS_VAULT_OPERATOR_LOGIN"] ??
    ""
  ).trim();
  if (operatorLogin === "" && options.requireTailscaleHeader !== false) {
    throw new Error(
      "IRIS_VAULT_OPERATOR_LOGIN is required when Tailscale header authentication is enabled.",
    );
  }
  const irisUrl =
    options.irisUrl ?? Bun.env["IRIS_PUBLIC_URL"] ?? `https://${rpID}:8443`;
  return {
    webauthn: {
      rpID,
      rpName: "Iris Vault",
      expectedOrigin,
      operatorLogin,
    },
    irisUrl,
  };
}

/** Iris answers on 443 and on its own port; both show the same page. */
function irisOrigins(rpID: string, irisUrl: string): string[] {
  return [...new Set([`https://${rpID}`, new URL(irisUrl).origin])];
}

/** The user the guard runs as, or null while it isn't installed. */
async function findGuardUid(stateDir: string): Promise<number | null> {
  if (process.getuid?.() !== 0) return null;
  try {
    const { uid } = await stat(stateDir);
    return uid === 0 ? null : uid;
  } catch {
    return null;
  }
}

export async function startVaultServer(
  options: VaultServerOptions = {},
): Promise<RunningVaultServer> {
  const paths = options.paths ?? defaultVaultPaths();
  // Ensure SQLite DB, -wal/-shm, and key files default to 0600.
  process.umask(0o077);

  await mkdir(paths.stateDir, { recursive: true, mode: 0o700 });
  await mkdir(paths.runDir, { recursive: true, mode: 0o755 });
  await chmod(paths.runDir, 0o755);

  const masterKey = await ensureMasterKey(paths.masterKeyPath);
  const browserToken = await ensureFileToken(
    paths.browserTokenPath,
    "iv_browser",
  );
  const brokerToken = await ensureFileToken(paths.brokerTokenPath, "iv_broker");

  const store = await VaultStore.open(paths.dbPath, masterKey);
  const { webauthn, irisUrl } = resolveVaultRuntimeConfig(options);
  const expectedOrigin = webauthn.expectedOrigin;

  const webApp = createVaultWebApp({
    store,
    webauthn,
    irisUrl,
    clientJsOverride: options.clientJsOverride,
    requireTailscaleHeader: options.requireTailscaleHeader,
  });
  const requestApp = createRequestSocketApp({
    store,
    brokerToken,
    publicBaseUrl: expectedOrigin,
    webauthn: {
      ...webauthn,
      expectedOrigin: irisOrigins(webauthn.rpID, irisUrl),
    },
    allowInsecureLocalhost: options.allowInsecureLocalhost,
  });
  const fillApp = createFillSocketApp({
    store,
    browserToken,
    allowInsecureLocalhost: options.allowInsecureLocalhost,
  });

  await Promise.all([
    rm(paths.webSocketPath, { force: true }),
    rm(paths.requestSocketPath, { force: true }),
    rm(paths.fillSocketPath, { force: true }),
    rm(paths.guardSocketPath, { force: true }),
  ]);

  const webServer = Bun.serve({
    unix: paths.webSocketPath,
    fetch: (req, srv) => {
      srv.timeout(req, 60);
      return webApp.fetch(req);
    },
  });
  const requestServer = Bun.serve({
    unix: paths.requestSocketPath,
    fetch: (req, srv) => {
      srv.timeout(req, 0);
      return requestApp.fetch(req);
    },
  });
  const guardUid = await findGuardUid(paths.guardStateDir);
  const guardServer =
    guardUid === null
      ? null
      : Bun.serve({
          unix: paths.guardSocketPath,
          fetch: (req) => requestApp.fetch(req),
        });
  if (guardUid !== null) {
    await chmod(paths.guardSocketPath, 0o600);
    await chown(paths.guardSocketPath, guardUid, 0);
  }
  const fillServer = Bun.serve({
    unix: paths.fillSocketPath,
    fetch: (req, srv) => {
      srv.timeout(req, 60);
      return fillApp.fetch(req);
    },
  });

  // web.sock: root:wheel 0600 (only UID 0 tailscaled can connect!)
  await chmod(paths.webSocketPath, 0o600);
  // request.sock & fill.sock: group-accessible by jerred (`staff`, gid 20)
  // AND strictly authenticated by 256-bit X-Iris-Broker-Token / X-Iris-Browser-Token.
  const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
  if (isRoot) {
    const staffGid = options.socketGroupGid ?? 20;
    await chown(paths.requestSocketPath, 0, staffGid);
    await chown(paths.fillSocketPath, 0, staffGid);
    await chmod(paths.requestSocketPath, 0o660);
    await chmod(paths.fillSocketPath, 0o660);
  } else {
    await chmod(paths.requestSocketPath, 0o600);
    await chmod(paths.fillSocketPath, 0o600);
  }

  return {
    paths,
    store,
    browserToken,
    brokerToken,
    stop: async () => {
      await Promise.all([
        webServer.stop(true),
        requestServer.stop(true),
        fillServer.stop(true),
        guardServer?.stop(true),
      ]);
      store.close();
      await Promise.all([
        rm(paths.webSocketPath, { force: true }),
        rm(paths.requestSocketPath, { force: true }),
        rm(paths.fillSocketPath, { force: true }),
        rm(paths.guardSocketPath, { force: true }),
      ]);
    },
  };
}
