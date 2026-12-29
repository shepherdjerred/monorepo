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

export function buildLaunchAgentPlist(options: {
  readonly remotePort: string;
  readonly remotePublicUrl: string;
  readonly remoteKvmTarget: string;
  readonly remoteKvmPort: string;
  readonly remoteKvmEmbed: string;
  readonly remoteVaultUrl: string;
}): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.jerred.iris</string>
  <key>ProgramArguments</key>
  <array>
    <string>/Users/jerred/.iris/app/${IRIS_DAEMON_APP_NAME}/Contents/MacOS/iris-daemon</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>IRIS_PORT</key>
    <string>${options.remotePort}</string>
    <key>IRIS_HOST</key>
    <string>127.0.0.1</string>
    <key>IRIS_PUBLIC_URL</key>
    <string>${options.remotePublicUrl}</string>
    <key>IRIS_WEB_DIST_DIR</key>
    <string>/Users/jerred/.iris/app/web</string>
    <key>IRIS_BIN_DIR</key>
    <string>/Users/jerred/.iris/app/bin</string>
    <key>IRIS_OPERATOR_LOGINS</key>
    <string>shepherdjerred@gmail.com</string>
    <key>IRIS_KVM_TARGET_URL</key>
    <string>${options.remoteKvmTarget}</string>
    <key>IRIS_KVM_PROXY_PORT</key>
    <string>${options.remoteKvmPort}</string>
    <key>IRIS_KVM_EMBED_URL</key>
    <string>${options.remoteKvmEmbed}</string>
    <key>IRIS_VAULT_URL</key>
    <string>${options.remoteVaultUrl}</string>
    <key>PATH</key>
    <string>/Users/jerred/.iris/app/bin:/Users/jerred/.local/share/mise/shims:/Users/jerred/.bun/bin:/Users/jerred/.local/bin:/opt/homebrew/opt/coreutils/libexec/gnubin:/opt/homebrew/opt/findutils/libexec/gnubin:/opt/homebrew/opt/gnu-sed/libexec/gnubin:/opt/homebrew/opt/grep/libexec/gnubin:/opt/homebrew/opt/gnu-tar/libexec/gnubin:/opt/homebrew/opt/gnu-which/libexec/gnubin:/opt/homebrew/opt/gawk/libexec/gnubin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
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
  <string>/Users/jerred/.iris/run/iris-daemon.out.log</string>
  <key>StandardErrorPath</key>
  <string>/Users/jerred/.iris/run/iris-daemon.err.log</string>
</dict>
</plist>
`;
}

export function buildHeartbeatAgentPlist(remotePort: string): string {
  const intervals: string[] = [];
  for (let hour = 8; hour <= 22; hour += 1) {
    if (hour > 8) {
      intervals.push(
        `    <dict><key>Hour</key><integer>${String(hour)}</integer><key>Minute</key><integer>0</integer></dict>`,
      );
    }
    if (hour < 22) {
      intervals.push(
        `    <dict><key>Hour</key><integer>${String(hour)}</integer><key>Minute</key><integer>30</integer></dict>`,
      );
    }
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.jerred.iris-heartbeat</string>
  <key>ProgramArguments</key>
  <array>
    <string>/Users/jerred/.iris/app/bin/iris-heartbeat</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>IRIS_PORT</key>
    <string>${remotePort}</string>
    <key>IRIS_HOST</key>
    <string>127.0.0.1</string>
    <key>IRIS_OPERATOR_LOGINS</key>
    <string>shepherdjerred@gmail.com</string>
  </dict>
  <key>StartCalendarInterval</key>
  <array>
${intervals.join("\n")}
  </array>
  <key>StandardOutPath</key>
  <string>/Users/jerred/.iris/run/iris-heartbeat.out.log</string>
  <key>StandardErrorPath</key>
  <string>/Users/jerred/.iris/run/iris-heartbeat.err.log</string>
</dict>
</plist>
`;
}

export function buildSyncAppsAgentPlist(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.jerred.iris-sync-apps</string>
  <key>ProgramArguments</key>
  <array>
    <string>/Users/jerred/.iris/app/bin/iris-sync-apps</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>IRIS_HOME</key>
    <string>/Users/jerred/.iris</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>StartInterval</key>
  <integer>300</integer>
  <key>StandardOutPath</key>
  <string>/Users/jerred/.iris/run/iris-sync-apps.out.log</string>
  <key>StandardErrorPath</key>
  <string>/Users/jerred/.iris/run/iris-sync-apps.err.log</string>
</dict>
</plist>
`;
}
