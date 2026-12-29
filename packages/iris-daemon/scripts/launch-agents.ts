import { z } from "zod";
import { IRIS_DAEMON_APP_NAME } from "./sign-macos.ts";

const TailscaleServeStatusSchema = z
  .object({
    Web: z
      .record(
        z.string(),
        z
          .object({
            Handlers: z
              .record(
                z.string(),
                z.object({ Proxy: z.string().optional() }).loose(),
              )
              .optional(),
          })
          .loose(),
      )
      .optional(),
  })
  .loose();

export function parsePort443ServingIris(
  statusJson: string,
  publicHost: string,
  remotePort: string,
): boolean {
  try {
    const parsed = TailscaleServeStatusSchema.safeParse(JSON.parse(statusJson));
    if (!parsed.success) return false;
    const proxy =
      parsed.data.Web?.[`${publicHost}:443`]?.Handlers?.["/"]?.Proxy;
    return proxy === `http://127.0.0.1:${remotePort}`;
  } catch {
    return false;
  }
}

function escapePlistString(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function buildLaunchAgentPlist(options: {
  readonly remoteHome: string;
  readonly remotePort: string;
  readonly remotePublicUrl: string;
  readonly remoteKvmTarget: string;
  readonly remoteKvmPort: string;
  readonly remoteKvmEmbed: string;
  readonly remoteVaultUrl: string;
  readonly operatorLogins?: string | undefined;
}): string {
  const home = options.remoteHome.replace(/\/+$/u, "");
  const irisRoot = `${home}/.iris`;
  const trimmedLogins = options.operatorLogins?.trim();
  const operatorLoginsEntry =
    trimmedLogins !== undefined && trimmedLogins !== ""
      ? `    <key>IRIS_OPERATOR_LOGINS</key>\n    <string>${escapePlistString(trimmedLogins)}</string>\n`
      : "";
  const pathValue = [
    `${irisRoot}/app/bin`,
    `${home}/.local/share/mise/shims`,
    `${home}/.bun/bin`,
    `${home}/.local/bin`,
    "/opt/homebrew/opt/coreutils/libexec/gnubin",
    "/opt/homebrew/opt/findutils/libexec/gnubin",
    "/opt/homebrew/opt/gnu-sed/libexec/gnubin",
    "/opt/homebrew/opt/grep/libexec/gnubin",
    "/opt/homebrew/opt/gnu-tar/libexec/gnubin",
    "/opt/homebrew/opt/gnu-which/libexec/gnubin",
    "/opt/homebrew/opt/gawk/libexec/gnubin",
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
  ].join(":");

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.jerred.iris</string>
  <key>ProgramArguments</key>
  <array>
    <string>${escapePlistString(`${irisRoot}/app/${IRIS_DAEMON_APP_NAME}/Contents/MacOS/iris-daemon`)}</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>IRIS_PORT</key>
    <string>${escapePlistString(options.remotePort)}</string>
    <key>IRIS_HOST</key>
    <string>127.0.0.1</string>
    <key>IRIS_PUBLIC_URL</key>
    <string>${escapePlistString(options.remotePublicUrl)}</string>
    <key>IRIS_WEB_DIST_DIR</key>
    <string>${escapePlistString(`${irisRoot}/app/web`)}</string>
    <key>IRIS_BIN_DIR</key>
    <string>${escapePlistString(`${irisRoot}/app/bin`)}</string>
${operatorLoginsEntry}    <key>IRIS_KVM_TARGET_URL</key>
    <string>${escapePlistString(options.remoteKvmTarget)}</string>
    <key>IRIS_KVM_PROXY_PORT</key>
    <string>${escapePlistString(options.remoteKvmPort)}</string>
    <key>IRIS_KVM_EMBED_URL</key>
    <string>${escapePlistString(options.remoteKvmEmbed)}</string>
    <key>IRIS_VAULT_URL</key>
    <string>${escapePlistString(options.remoteVaultUrl)}</string>
    <key>PATH</key>
    <string>${escapePlistString(pathValue)}</string>
    <key>MISE_QUIET</key>
    <string>1</string>
    <key>UV_NO_PROGRESS</key>
    <string>1</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${escapePlistString(`${irisRoot}/run/iris-daemon.out.log`)}</string>
  <key>StandardErrorPath</key>
  <string>${escapePlistString(`${irisRoot}/run/iris-daemon.err.log`)}</string>
</dict>
</plist>
`;
}
