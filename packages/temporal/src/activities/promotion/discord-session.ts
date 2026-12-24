import path from "node:path";
import { z } from "zod/v4";
import {
  PromotionSignInReasonSchema,
  promotionSignInNotice,
  type PromotionSignInReason,
} from "#shared/promotion/sign-in.ts";
import { promotionTotp } from "./access/otp.ts";

type DiscordLogin = {
  username: string;
  email?: string | undefined;
  password: string;
  otp?: string | undefined;
  session?: string | undefined;
};

export class PromotionSignInError extends Error {
  constructor(readonly reason: PromotionSignInReason) {
    super(promotionSignInNotice(reason));
    this.name = "PromotionSignInError";
  }
}

/** Toolkit names the reason in brackets. Its other output stays private. */
export function promotionDiscordFailure(stderr: string): Error {
  const name = /Discord login failed \[([a-z-]+)\]/.exec(stderr)?.[1];
  const signIn = PromotionSignInReasonSchema.safeParse(name);
  if (signIn.success) return new PromotionSignInError(signIn.data);
  return new Error(
    name === "network"
      ? "Outreach Discord could not be reached; retrying later"
      : "Outreach Discord bootstrap failed; private credential output withheld",
  );
}

/**
 * A saved session is the only credential used when one is enrolled: repeating a
 * password login from a new place is what makes Discord challenge the account.
 */
export function promotionDiscordStart(login: DiscordLogin): {
  mode: "--user-only" | "--password-login";
  env: Record<string, string>;
} {
  if (login.session !== undefined)
    return {
      mode: "--user-only",
      env: { DISCORD_USER_TOKEN: login.session },
    };
  return {
    mode: "--password-login",
    env: {
      DISCORD_USER_EMAIL: z.email().parse(login.email ?? login.username),
      DISCORD_USER_PASSWORD: login.password,
      ...(login.otp === undefined
        ? {}
        : { DISCORD_USER_OTP_CODE: promotionTotp(login.otp) }),
    },
  };
}

const Identity = z.object({
  identities: z.object({
    user: z.object({ id: z.literal("1560536854556839948"), tag: z.string() }),
    bot: z.never().optional(),
  }),
});

/** Parent-owned login. Neither vault access nor inference credentials reach the daemon. */
let failedBatch: { id: string; error: Error } | undefined;

export async function ensurePromotionDiscord(
  login: DiscordLogin,
  socket: string,
  batchId: string,
) {
  if (failedBatch?.id === batchId) throw failedBatch.error;
  try {
    await bootstrapPromotionDiscord(login, socket);
  } catch (error) {
    const failure =
      error instanceof Error ? error : new Error("Outreach bootstrap failed");
    failedBatch = { id: batchId, error: failure };
    throw failure;
  }
}

async function bootstrapPromotionDiscord(login: DiscordLogin, socket: string) {
  const status = async () => {
    const response = await fetch("http://discord/status", {
      unix: socket,
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error("Discord status unavailable");
    const identity = Identity.parse(await response.json());
    if (identity.identities.user.tag.replace(/#0$/, "") !== "the.storm.mc")
      throw new Error("Outreach identity mismatch");
  };
  const available = await Bun.file(
    path.join(path.dirname(socket), "state.json"),
  ).exists();
  if (available) {
    try {
      await status();
      return;
    } catch (error) {
      if (!(
        error instanceof Error &&
        "code" in error &&
        ["ENOENT", "ECONNREFUSED"].includes(String(error.code))
      ))
        throw error;
    }
  }
  const start = promotionDiscordStart(login);
  const env: Record<string, string | undefined> = Object.fromEntries(
    [
      "PATH",
      "HOME",
      "TMPDIR",
      "LANG",
      "TZ",
      "NODE_EXTRA_CA_CERTS",
      "SSL_CERT_FILE",
    ].map((k) => [k, Bun.env[k]]),
  );
  env["TOOLKIT_DISCORD_DIR"] = path.dirname(socket);
  if (available) {
    const stopped = Bun.spawn(["toolkit", "discord", "daemon", "stop"], {
      env,
      stdout: "ignore",
      stderr: "ignore",
      stdin: "ignore",
      windowsHide: true,
    });
    if ((await stopped.exited) !== 0)
      throw new Error("Cannot reclaim stale outreach daemon");
  }
  Object.assign(env, start.env);
  const child = Bun.spawn(
    ["toolkit", "discord", "daemon", "start", start.mode, "--ttl", "30m"],
    { env, stdout: "pipe", stderr: "pipe", stdin: "ignore", windowsHide: true },
  );
  const results = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (results[2] !== 0) throw promotionDiscordFailure(results[1]);
  await status();
}
