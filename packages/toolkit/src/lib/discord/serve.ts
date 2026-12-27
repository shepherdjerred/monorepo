import { mkdir } from "node:fs/promises";
import { createDaemonErrorReporter } from "@shepherdjerred/console-server";
import {
  jsonlLogger,
  serveUnixDaemon,
} from "@shepherdjerred/unix-socket-daemon";
import { Client as BotClient, Events, GatewayIntentBits } from "discord.js";
import { Client as UserClient } from "discord.js-selfbot-v13";
import { withinDiscordCaller } from "#lib/discord/caller-lifetime.ts";
import {
  discordPasswordToken,
  discordDaemonEnvironment,
} from "#lib/discord/auth.ts";
import {
  DiscordLoginError,
  discordGatewayFailure,
} from "#lib/discord/login-failure.ts";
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
  SOCKET_PATH,
  STATE_PATH,
} from "#lib/discord/ipc.ts";

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const logLine = jsonlLogger(LOGS_DIR);
const errors = createDaemonErrorReporter("toolkit-discord-daemon");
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

async function loginBot(token: string): Promise<BotClient> {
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
  logLine("bot ready", { tag: bot.user?.tag });
  return bot;
}

export function createDiscordUserClient(): UserClient {
  return new UserClient({
    retryLimit: 0,
    restRequestTimeout: 20_000,
    rejectOnRateLimit: ({ method }) => method.toLowerCase() !== "get",
  });
}

async function loginUser(token: string): Promise<UserClient> {
  const user = createDiscordUserClient();
  user.on("error", (error) => {
    errors.report(error, "user-client");
    logLine("user client error", { error: getErrorMessage(error) });
  });
  try {
    await Promise.all([waitForReady(user, "user"), user.login(token)]);
  } catch (error) {
    user.destroy();
    throw new DiscordLoginError(discordGatewayFailure(error));
  }
  logLine("user ready", { tag: user.user?.tag });
  return user;
}

async function loginUserWithPassword(): Promise<UserClient> {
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
    await Promise.all([waitForReady(user, "user"), user.login(token)]);
    logLine("user ready", { tag: user.user?.tag });
    return user;
  } catch (error) {
    user.destroy();
    throw new DiscordLoginError(discordGatewayFailure(error));
  }
}

export async function runDiscordDaemon(
  options: { passwordLogin?: boolean; userOnly?: boolean } = {},
): Promise<void> {
  if (options.passwordLogin === true && options.userOnly === true)
    throw new Error("Choose --password-login or --user-only, not both");
  const credentials: Record<string, string> =
    options.passwordLogin === true
      ? {}
      : discordDaemonEnvironment(Bun.env, {
          passwordLogin: false,
          userOnly: options.userOnly === true,
        });
  const botToken = credentials["DISCORD_BOT_TOKEN"];
  const userToken = credentials["DISCORD_USER_TOKEN"];
  delete Bun.env["DISCORD_BOT_TOKEN"];
  delete Bun.env["DISCORD_USER_TOKEN"];
  const hasBot = botToken != null && botToken.length > 0;
  const hasUser = userToken != null && userToken.length > 0;
  if (!hasBot && !hasUser && options.passwordLogin !== true) {
    throw new Error(
      "At least one of DISCORD_BOT_TOKEN / DISCORD_USER_TOKEN must be set",
    );
  }
  const ttlRaw = Bun.env["TOOLKIT_DISCORD_TTL_SECONDS"];
  const ttlSeconds =
    ttlRaw != null && ttlRaw.length > 0
      ? Number.parseInt(ttlRaw, 10)
      : DEFAULT_TTL_SECONDS;

  await mkdir(LOGS_DIR, { recursive: true });
  try {
    await errors.run("serve", () =>
      startDaemon({
        botToken,
        userToken,
        hasBot,
        hasUser,
        ttlSeconds,
        passwordLogin: options.passwordLogin === true,
      }),
    );
  } catch (error) {
    logLine("fatal startup error", { error: getErrorMessage(error) });
    throw error;
  }
}

async function startDaemon(opts: {
  botToken: string | undefined;
  userToken: string | undefined;
  hasBot: boolean;
  hasUser: boolean;
  ttlSeconds: number;
  passwordLogin: boolean;
}): Promise<void> {
  const { botToken, userToken, hasBot, hasUser, ttlSeconds } = opts;
  const ctx: DaemonContext = {
    bot: opts.passwordLogin
      ? null
      : hasBot && botToken != null
        ? await loginBot(botToken)
        : null,
    user: opts.passwordLogin
      ? await loginUserWithPassword()
      : hasUser && userToken != null
        ? await loginUser(userToken)
        : null,
    voice: null,
    startedAt: new Date().toISOString(),
    ttlSeconds,
    lastActivity: Date.now(),
  };

  const state: DaemonState = {
    pid: process.pid,
    startedAt: ctx.startedAt,
    ttlSeconds,
    identities: identities(ctx),
  };
  await serveUnixDaemon({
    socketPath: SOCKET_PATH,
    statePath: STATE_PATH,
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
    socket: SOCKET_PATH,
    ttlSeconds,
    identities: identities(ctx),
  });
}
