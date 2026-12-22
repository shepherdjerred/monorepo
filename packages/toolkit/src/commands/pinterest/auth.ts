import crypto from "node:crypto";
import {
  DEFAULT_PINTEREST_OAUTH_SCOPES,
  PINTEREST_API_BASE,
  PINTEREST_SANDBOX_API_BASE,
  buildPinterestAuthorizeUrl,
  exchangePinterestAuthorizationCode,
} from "@shepherdjerred/ops-clients/pinterest/auth.ts";
import { PinterestClient } from "@shepherdjerred/ops-clients/pinterest/client.ts";
import { formatJson } from "#lib/output/formatter.ts";
import { resolvePinterestAppCredentials } from "./client.ts";

const HOMELAB_VAULT_ID = "v64ocnykdqju4ui6j6pua56xw4";
const PINTEREST_ADS_ITEM = "pinterest-ads-api";
const AUTH_TIMEOUT_MS = 300_000;

export type PinterestAuthCommandOptions = {
  readonly port?: number | undefined;
  readonly scopes?: readonly string[] | undefined;
  readonly sandbox?: boolean | undefined;
  readonly saveOp?: boolean | undefined;
  readonly openBrowser?: boolean | undefined;
  readonly json?: boolean | undefined;
};

async function waitForOAuthCallback(input: {
  readonly port: number;
  readonly expectedState: string;
}): Promise<string> {
  const {
    promise,
    resolve: resolveCode,
    reject: rejectCode,
  } = Promise.withResolvers<string>();

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: input.port,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname !== "/callback") {
        return new Response("Not found", { status: 404 });
      }
      const error = url.searchParams.get("error");
      if (error !== null) {
        const desc = url.searchParams.get("error_description") ?? error;
        rejectCode(new Error(`Pinterest OAuth denied: ${desc}`));
        return new Response("Pinterest OAuth denied. You may close this tab.", {
          status: 400,
        });
      }
      const state = url.searchParams.get("state");
      const code = url.searchParams.get("code");
      if (code === null || state !== input.expectedState || code.length === 0) {
        rejectCode(new Error("Pinterest OAuth callback state mismatch."));
        return new Response("State mismatch. You may close this tab.", {
          status: 400,
        });
      }
      resolveCode(code);
      return new Response(
        "Pinterest OAuth succeeded! Return to your terminal — you may close this tab.",
        { status: 200 },
      );
    },
  });

  const timer = setTimeout(() => {
    rejectCode(new Error("Timed out waiting for Pinterest OAuth callback."));
  }, AUTH_TIMEOUT_MS);

  try {
    return await promise;
  } finally {
    clearTimeout(timer);
    await Bun.sleep(150);
    await server.stop();
  }
}

async function saveRefreshTokenToOnePassword(
  refreshToken: string,
): Promise<void> {
  const proc = Bun.spawn(
    [
      "op",
      "item",
      "edit",
      PINTEREST_ADS_ITEM,
      "--vault",
      HOMELAB_VAULT_ID,
      `PINTEREST_REFRESH_TOKEN[password]=${refreshToken}`,
    ],
    { stdout: "pipe", stderr: "pipe", windowsHide: true },
  );
  const [exitCode, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stderr).text(),
  ]);
  if (exitCode !== 0) {
    throw new Error(
      `Failed to save PINTEREST_REFRESH_TOKEN to 1Password item '${PINTEREST_ADS_ITEM}': ${stderr.trim()}`,
    );
  }
}

export async function pinterestAuthCommand(
  options: PinterestAuthCommandOptions = {},
): Promise<void> {
  const { clientId, clientSecret } = await resolvePinterestAppCredentials();
  const port = options.port ?? 8787;
  const redirectUri = `http://localhost:${String(port)}/callback`;
  const state = crypto.randomBytes(16).toString("hex");
  const scopes = options.scopes ?? DEFAULT_PINTEREST_OAUTH_SCOPES;
  const authorizeUrl = buildPinterestAuthorizeUrl({
    clientId,
    redirectUri,
    scopes,
    state,
  });

  console.error(`Listening for Pinterest OAuth callback on ${redirectUri}`);
  console.error(`Authorize URL:\n${authorizeUrl}\n`);
  if (options.openBrowser !== false && process.platform === "darwin") {
    Bun.spawn(["open", authorizeUrl], {
      stdout: "ignore",
      stderr: "ignore",
      windowsHide: true,
    });
  }

  const code = await waitForOAuthCallback({ port, expectedState: state });
  const apiBase =
    options.sandbox === true ? PINTEREST_SANDBOX_API_BASE : PINTEREST_API_BASE;
  const token = await exchangePinterestAuthorizationCode({
    clientId,
    clientSecret,
    code,
    redirectUri,
    apiBase,
  });

  if (token.refreshToken === undefined) {
    throw new Error(
      "Pinterest OAuth succeeded but did not return a refresh_token.",
    );
  }

  const verifyClient = new PinterestClient({
    credentials: {
      mode: "refresh_token",
      clientId,
      clientSecret,
      refreshToken: token.refreshToken,
    },
    sandbox: options.sandbox,
  });
  const accounts = await verifyClient.listAdAccounts();

  let savedToOp = false;
  if (options.saveOp === true) {
    await saveRefreshTokenToOnePassword(token.refreshToken);
    savedToOp = true;
  }

  const summary = {
    authenticated: true,
    savedToOnePassword: savedToOp,
    onePasswordItem: PINTEREST_ADS_ITEM,
    scope: token.scope ?? scopes.join(","),
    adAccounts: accounts.map((a) => ({ id: a.id, name: a.name ?? null })),
  };

  if (options.json === true) {
    console.log(formatJson(summary));
    return;
  }

  console.log(
    [
      "## Pinterest OAuth Complete",
      "",
      `- **Scopes:** ${summary.scope}`,
      `- **Verified Ad Accounts:** ${accounts.map((a) => `${a.id} (${a.name ?? "unnamed"})`).join(", ") || "none"}`,
      `- **Saved to 1Password (${PINTEREST_ADS_ITEM}):** ${savedToOp ? "yes (run `toolkit credentials flush PINTEREST_REFRESH_TOKEN` if cached)" : "no (re-run with --save-op to store PINTEREST_REFRESH_TOKEN without printing it)"}`,
    ].join("\n"),
  );
}
