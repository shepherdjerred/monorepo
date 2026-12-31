import { ZodError } from "zod";
import {
  RiotBudgetRefusedError,
  RiotHttpError,
  RiotTransportError,
} from "#src/league/api/client/errors.ts";

/**
 * Why a personal read failed, short enough to store and log as it is:
 * `riot_404` and the like for Riot's own status, `riot_budget` for a call that
 * was never sent, `riot_transport` for no answer, `riot_invalid` for an answer
 * of the wrong shape, and `riot_unexpected` for anything else.
 */
export type PersonalRiotErrorCode = `riot_${string}`;

/**
 * The only error the personal client throws. The Riot client's own errors hold
 * the request URL, and with it the player's PUUID or the game's ID, so none of
 * that is kept: not in the message, and not as a `cause`, which error reports
 * print too.
 */
export class PersonalRiotError extends Error {
  readonly code: PersonalRiotErrorCode;
  /** How long to leave this host alone, where Riot or the budget said. */
  readonly waitMs: number | undefined;

  constructor(code: PersonalRiotErrorCode, waitMs?: number) {
    super(`Personal Riot read failed: ${code}`);
    this.name = "PersonalRiotError";
    this.code = code;
    this.waitMs = waitMs;
  }
}

export function toPersonalRiotError(error: unknown): PersonalRiotError {
  if (error instanceof RiotHttpError) {
    return new PersonalRiotError(
      `riot_${error.status.toString()}`,
      retryAfterMs(error.headers),
    );
  }
  if (error instanceof RiotBudgetRefusedError) {
    return new PersonalRiotError("riot_budget", error.waitMs);
  }
  // A timeout or a dropped connection while the body is read is a transport
  // failure too, and reaches here as the runtime's own error.
  if (error instanceof RiotTransportError || error instanceof DOMException) {
    return new PersonalRiotError("riot_transport");
  }
  if (error instanceof ZodError || error instanceof SyntaxError) {
    return new PersonalRiotError("riot_invalid");
  }
  return new PersonalRiotError("riot_unexpected");
}

function retryAfterMs(headers: Headers): number | undefined {
  const header = headers.get("retry-after");
  if (header === null || header.trim() === "") return undefined;
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : undefined;
}
