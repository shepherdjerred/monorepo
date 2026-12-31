import { z } from "zod";
import { discordAuthenticationTransport } from "#lib/discord/auth-transport.ts";
import { NAMED_IDENTITIES, type NamedIdentity } from "#lib/discord/identity.ts";
import {
  DiscordLoginError,
  discordLoginErrorFailure,
  discordLoginResponseFailure,
  type DiscordLoginFailure,
} from "#lib/discord/login-failure.ts";

export function discordDaemonEnvironment(
  source: Readonly<Record<string, string | undefined>>,
  mode: {
    passwordLogin: boolean;
    userOnly: boolean;
    identity?: NamedIdentity | undefined;
  },
): Record<string, string> {
  if (mode.identity !== undefined && (mode.passwordLogin || mode.userOnly))
    throw new Error(
      `--as ${mode.identity} has its own token; drop --password-login or --user-only`,
    );
  if (mode.passwordLogin && mode.userOnly)
    throw new Error("Choose --password-login or --user-only, not both");
  const keys = [
    "PATH",
    "Path",
    "HOME",
    "USERPROFILE",
    "HOMEDRIVE",
    "HOMEPATH",
    "APPDATA",
    "LOCALAPPDATA",
    "TMPDIR",
    "TEMP",
    "TMP",
    "SYSTEMROOT",
    "SystemRoot",
    "WINDIR",
    "COMSPEC",
    "ComSpec",
    "PATHEXT",
    "LANG",
    "USER",
    "LOGNAME",
    "SHELL",
    "TERM",
    "TZ",
    "NODE_EXTRA_CA_CERTS",
    "SSL_CERT_FILE",
    "TOOLKIT_DISCORD_DIR",
    "TOOLKIT_DISCORD_TTL_SECONDS",
  ];
  if (mode.identity !== undefined)
    keys.push(NAMED_IDENTITIES[mode.identity].credential);
  else if (mode.passwordLogin)
    keys.push(
      "DISCORD_USER_EMAIL",
      "DISCORD_USER_PASSWORD",
      "DISCORD_USER_OTP_CODE",
    );
  else {
    keys.push("DISCORD_USER_TOKEN");
    if (!mode.userOnly) keys.push("DISCORD_BOT_TOKEN");
  }
  return Object.fromEntries(
    keys.flatMap((key) =>
      source[key] === undefined ? [] : [[key, source[key]]],
    ),
  );
}

/** Password-manager credentials are exchanged in memory; challenges need operator action. */
export async function discordPasswordToken(
  email: string,
  password: string,
  request?: (url: string, init: RequestInit) => Promise<Response>,
  otpCode?: string,
): Promise<string> {
  const transport =
    request === undefined ? discordAuthenticationTransport() : undefined;
  const send = request ?? transport?.request;
  if (send === undefined)
    throw new Error("Discord authentication transport missing");
  let reason: DiscordLoginFailure;
  try {
    const response = await send("https://discord.com/api/v9/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        login: email,
        password,
        undelete: false,
        gift_code_sku_id: null,
        login_source: null,
      }),
      signal: AbortSignal.timeout(30_000),
    });
    const body: unknown = await response.json();
    const parsed = z.object({ token: z.string().min(1) }).safeParse(body);
    if (response.ok && parsed.success) return parsed.data.token;
    reason = discordLoginResponseFailure(response.status, body);
    const challenge = z
      .object({
        mfa: z.literal(true),
        ticket: z.string().min(1),
        login_instance_id: z.string().min(1).optional(),
      })
      .safeParse(body);
    if (
      otpCode !== undefined &&
      /^\d{6}$/.test(otpCode) &&
      response.ok &&
      challenge.success
    ) {
      const verification = await send(
        "https://discord.com/api/v9/auth/mfa/totp",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            code: otpCode,
            ticket: challenge.data.ticket,
            ...(challenge.data.login_instance_id === undefined
              ? {}
              : { login_instance_id: challenge.data.login_instance_id }),
            gift_code_sku_id: null,
            login_source: null,
          }),
          signal: AbortSignal.timeout(30_000),
        },
      );
      const verified: unknown = await verification.json();
      const session = z
        .object({ token: z.string().min(1) })
        .safeParse(verified);
      if (verification.ok && session.success) return session.data.token;
      reason = discordLoginResponseFailure(verification.status, verified);
    }
  } catch (error) {
    // Native HTTP errors can carry the credential-bearing request. Do not forward them.
    reason = discordLoginErrorFailure(error);
  } finally {
    transport?.close();
  }
  throw new DiscordLoginError(reason);
}
