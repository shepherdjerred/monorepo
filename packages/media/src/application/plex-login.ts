import { z } from "zod";
import { MediaError } from "./errors.ts";

type LoginStage =
  | "login_lookup"
  | "resolve_pin"
  | "library_access"
  | "login_commit";

export function plexUnavailable(status: 429 | 502 = 502) {
  return new MediaError(
    "plex_unavailable",
    "Plex authentication is temporarily unavailable",
    status,
  );
}

/** Never retain the original error. It may contain a device URL or provider payload. */
export class PlexLoginFailure extends Error {
  readonly category;

  constructor(
    readonly stage: LoginStage,
    error: unknown,
  ) {
    super("Plex login failed");
    this.category =
      error instanceof MediaError && error.code === "plex_unavailable"
        ? "plex_unavailable"
        : error instanceof z.ZodError
          ? "schema"
          : error instanceof SyntaxError
            ? "serialized_contract"
            : error instanceof TypeError
              ? "type_contract"
              : "unexpected";
  }
}

export async function loginStep<T>(
  stage: LoginStage,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (
      error instanceof MediaError &&
      !(error.code === "plex_unavailable" && error.status === 502)
    )
      throw error;
    throw new PlexLoginFailure(stage, error);
  }
}
