import { mkdir } from "node:fs/promises";
import { createDaemonErrorReporter } from "@shepherdjerred/console-server";
import {
  jsonlLogger,
  serveUnixDaemon,
} from "@shepherdjerred/unix-socket-daemon";
import { Client as BotClient, Events, GatewayIntentBits } from "discord.js";
import { ToolkitDiscordUserClient } from "#lib/discord/user-client.ts";
import type { GatewayClientOptions } from "@shepherdjerred/discord-user-gateway/protocol";
import { withinDiscordCaller } from "#lib/discord/caller-lifetime.ts";
import {
  discordPasswordToken,
  discordDaemonEnvironment,
} from "#lib/discord/auth.ts";
import {
  DiscordLoginError,
  discordGatewayFailure,
} from "#lib/discord/login-failure.ts";
import { NAMED_IDENTITIES, type NamedIdentity } from "#lib/discord/identity.ts";
import type { UserRequestLimits } from "#lib/discord/user-client.ts";
import {
  type DaemonContext,
  identities,
  leaveVoice,
  routeRequest,
} from "#lib/discord/handlers.ts";
import {
  type DaemonState,
  DEFAULT_TTL_SECONDS,
  LOGS_DIR,
  discordDaemonPaths,
} from "#lib/discord/ipc.ts";

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

let logLine = jsonlLogger(LOGS_DIR);
const errors = createDaemonErrorReporter("toolkit-discord-daemon");

/** Jerred's own account stays well under what the Discord app itself sends. */
const OWN_ACCOUNT_LIMITS: UserRequestLimits = {
  minIntervalMs: 1000,
  maxRetryWaitMs: 60_000,
};

function waitForReady(
  client: { once: (event: string, fn: () => void) => unknown },
  label: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const error = new Error(`${label} client not ready after 30s`);
      error.name = "TimeoutError";
      reject(error);
    }, 30_000);
    client.once("ready", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function loginBot(
  token: string,
  expectedUserId?: string,
): Promise<BotClient> {
  const bot = new BotClient({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.GuildVoiceStates,
    ],
  });
  bot.on(Events.Error, (error) => {
    errors.report(error, "bot-client");
    logLine("bot client error", { error: getErrorMessage(error) });
  });
  const ready = waitForReady(bot, "bot");
  await bot.login(token);
  await ready;
  if (expectedUserId !== undefined && bot.user?.id !== expectedUserId) {
    await bot.destroy();
    throw new Error(
      `Bot token belongs to a different application than the expected ${expectedUserId}`,
    );
  }
  logLine("bot ready", { tag: bot.user?.tag });
  return bot;
}

export function createDiscordUserClient(
  options?: GatewayClientOptions,
  limits?: UserRequestLimits,
): ToolkitDiscordUserClient {
  return new ToolkitDiscordUserClient(options, limits);
}

async function loginUser(
  token: string,
  limits?: UserRequestLimits,
): Promise<ToolkitDiscordUserClient> {
  const user = createDiscordUserClient(undefined, limits);
  user.on("error", (error) => {
    errors.report(error, "user-client");
    logLine("user client error", { error: getErrorMessage(error) });
  });
  try {
    await user.login(token);
  } catch (error) {
    user.destroy();
    throw new DiscordLoginError(discordGatewayFailure(error));
  }
  logLine("user ready", { tag: user.user?.tag });
  return user;
}

async function loginUserWithPassword(): Promise<ToolkitDiscordUserClient> {
  const email = Bun.env["DISCORD_USER_EMAIL"],
    password = Bun.env["DISCORD_USER_PASSWORD"],
    otpCode = Bun.env["DISCORD_USER_OTP_CODE"];
  delete Bun.env["DISCORD_USER_EMAIL"];
  delete Bun.env["DISCORD_USER_PASSWORD"];
  delete Bun.env["DISCORD_USER_OTP_CODE"];
  if (
    email === undefined ||
    email === "" ||
    password === undefined ||
    password === ""
  )
    throw new Error("Discord login credentials are missing");
  const user = createDiscordUserClient();
  try {
    const token = await discordPasswordToken(
      email,
      password,
      undefined,
      otpCode,
    );
    await user.login(token);
    logLine("user ready", { tag: user.user?.tag });
    return user;
  } catch (error) {
    user.destroy();
    throw new DiscordLoginError(discordGatewayFailure(error));
  }
}

type DaemonOptions = {
  passwordLogin?: boolean;
  userOnly?: boolean;
  identity?: NamedIdentity | undefined;
};

type DaemonTokens = {
  readonly botToken: string | undefined;
  readonly userToken: string | undefined;
};

/** Reads this daemon's tokens, then drops every Discord token from the environment. */
function takeDaemonTokens(options: DaemonOptions): DaemonTokens {
  const { identity } = options;
  const credentials: Record<string, string> =
    options.passwordLogin === true
      ? {}
      : discordDaemonEnvironment(Bun.env, {
          passwordLogin: false,
          userOnly: options.userOnly === true,
          identity,
        });
  delete Bun.env["DISCORD_BOT_TOKEN"];
  delete Bun.env["DISCORD_USER_TOKEN"];
  delete Bun.env["DISCORD_STORM_BOT_TOKEN"];
  delete Bun.env["DISCORD_ME_USER_TOKEN"];
  if (identity === undefined) {
    return {
      botToken: credentials["DISCORD_BOT_TOKEN"],
      userToken: credentials["DISCORD_USER_TOKEN"],
    };
  }
  const { credential, kind } = NAMED_IDENTITIES[identity];
  const token = credentials[credential];
  return kind === "bot"
    ? { botToken: token, userToken: undefined }
    : { botToken: undefined, userToken: token };
}

export async function runDiscordDaemon(
  options: DaemonOptions = {},
): Promise<void> {
  if (options.passwordLogin === true && options.userOnly === true)
    throw new Error("Choose --password-login or --user-only, not both");
  const { identity } = options;
  const { botToken, userToken } = takeDaemonTokens(options);
  const hasBot = botToken != null && botToken.length > 0;
  const hasUser = userToken != null && userToken.length > 0;
  if (!hasBot && !hasUser && options.passwordLogin !== true) {
    throw new Error(
      identity === undefined
        ? "At least one of DISCORD_BOT_TOKEN / DISCORD_USER_TOKEN must be set"
        : `${NAMED_IDENTITIES[identity].credential} must be set`,
    );
  }
  const ttlRaw = Bun.env["TOOLKIT_DISCORD_TTL_SECONDS"];
  const ttlSeconds =
    ttlRaw != null && ttlRaw.length > 0
      ? Number.parseInt(ttlRaw, 10)
      : DEFAULT_TTL_SECONDS;

  const { logs } = discordDaemonPaths(identity);
  await mkdir(logs, { recursive: true });
  logLine = jsonlLogger(logs);
  try {
    await errors.run("serve", () =>
      startDaemon({
        botToken,
        userToken,
        hasBot,
        hasUser,
        ttlSeconds,
        passwordLogin: options.passwordLogin === true,
        identity,
      }),
    );
  } catch (error) {
    logLine("fatal startup error", { error: getErrorMessage(error) });
    throw error;
  }
}

type StartOptions = DaemonTokens & {
  readonly hasBot: boolean;
  readonly hasUser: boolean;
  readonly ttlSeconds: number;
  readonly passwordLogin: boolean;
  readonly identity: NamedIdentity | undefined;
};

async function loginWithTokens(
  opts: StartOptions,
): Promise<Pick<DaemonContext, "bot" | "user">> {
  const { botToken, userToken, identity } = opts;
  const expectedUserId =
    identity === undefined
      ? undefined
      : NAMED_IDENTITIES[identity].expectedUserId;
  const limits = identity === "me" ? OWN_ACCOUNT_LIMITS : undefined;
  return {
    bot:
      botToken != null && opts.hasBot
        ? await loginBot(botToken, expectedUserId)
        : null,
    user:
      userToken != null && opts.hasUser
        ? await loginUser(userToken, limits)
        : null,
  };
}

async function startDaemon(opts: StartOptions): Promise<void> {
  const { ttlSeconds, identity } = opts;
  const paths = discordDaemonPaths(identity);
  const ctx: DaemonContext = {
    ...(opts.passwordLogin
      ? { bot: null, user: await loginUserWithPassword() }
      : await loginWithTokens(opts)),
    ...(identity === undefined ? {} : { identity }),
    voice: null,
    startedAt: new Date().toISOString(),
    ttlSeconds,
    lastActivity: Date.now(),
  };

  const state: DaemonState = {
    pid: process.pid,
    startedAt: ctx.startedAt,
    ttlSeconds,
    ...(identity === undefined ? {} : { identity }),
    identities: identities(ctx),
  };
  await serveUnixDaemon({
    socketPath: paths.socket,
    statePath: paths.state,
    state,
    marker: "discord serve",
    ttlSeconds,
    lastActivity: () => ctx.lastActivity,
    handle: async (url, request) => {
      // A disconnected writer must not leave an SDK request queued in this process.
      return url.pathname === "/send" || url.pathname === "/slash"
        ? await withinDiscordCaller(request, () =>
            routeRequest(ctx, url, request),
          )
        : await routeRequest(ctx, url, request);
    },
    onShutdown: async () => {
      leaveVoice(ctx);
      if (ctx.user !== null) {
        try {
          ctx.user.destroy();
        } catch (error) {
          logLine("user destroy failed", { error: getErrorMessage(error) });
        }
      }
      if (ctx.bot !== null) await ctx.bot.destroy();
    },
    onError: errors.onError,
    flushErrors: errors.flush,
    log: logLine,
  });

  logLine("daemon listening", {
    socket: paths.socket,
    ttlSeconds,
    identities: identities(ctx),
  });
}
