import type { NextFunction, Request, Response } from "express";
import { z } from "zod";
import type { GameId } from "@arcade/common/catalog.ts";
import type { Logger } from "@shepherdjerred/discord-plays-core/logger.ts";
import { reportGameError } from "@shepherdjerred/discord-plays-core/entry.ts";
import { UserError } from "#src/errors.ts";

export function reportArcadeSessionError(logger: Logger, error: unknown): void {
  logger.error("arcade session failed", error);
  reportGameError(error, {
    component: "arcade-session",
    operation: "session.error",
  });
}

export function reportArcadeSocketError(
  logger: Logger,
  kind: string,
  error: unknown,
): void {
  if (error instanceof UserError) return;
  logger.error("arcade control failed", error);
  reportGameError(error, {
    component: "arcade-socket",
    operation: `socket.${kind}`,
  });
}

export function reportArcadeCommandError(
  logger: Logger,
  operation: "discord.command" | "discord.command_reply",
  error: unknown,
): void {
  if (operation === "discord.command" && error instanceof UserError) return;
  logger.error(
    operation === "discord.command"
      ? "arcade slash command failed"
      : "could not report command failure",
    error,
  );
  reportGameError(error, { component: "arcade-bot", operation });
}

export function reportGameStartFailure(
  logger: Logger,
  details: {
    readonly error: unknown;
    readonly gameId: GameId;
    readonly guildId: string;
    readonly trigger: "http" | "discord";
  },
): void {
  logger.error("game start failed", details.error);
  reportGameError(details.error, {
    component: "arcade-session",
    operation: "game.start",
    gameId: details.gameId,
    guildId: details.guildId,
    trigger: details.trigger,
  });
}

export function createArcadeErrorMiddleware(logger: Logger) {
  return (
    error: unknown,
    request: Request,
    response: Response,
    _next: NextFunction,
  ): void => {
    if (error instanceof UserError)
      response.status(error.status).type("text").send(error.message);
    else if (error instanceof z.ZodError)
      response.status(400).type("text").send("That request is not valid.");
    else {
      logger.error("arcade request failed", error);
      reportGameError(error, {
        component: "arcade-http",
        operation: "http.request",
        method: request.method,
        route: request.path,
      });
      response
        .status(500)
        .type("text")
        .send("Arcade could not complete that request.");
    }
  };
}
