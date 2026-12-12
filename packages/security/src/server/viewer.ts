/**
 * Browser actor identity. Hub has no login of its own: the tailnet is the
 * access boundary and actors are self-asserted for attribution, not
 * authorization. Hub's Tailscale ingress inserts `Tailscale-User-Login` and
 * `Tailscale-User-Name` for requests from a user's device, so when present
 * they name the human; a human actor in a mutation body is replaced by
 * `human:<login>`. Agent, runner, and system actors keep their identity.
 */
import { ActorInputSchema, type ActorInput } from "#shared/contract.ts";

export const TAILSCALE_LOGIN_HEADER = "tailscale-user-login";
export const TAILSCALE_NAME_HEADER = "tailscale-user-name";

const MAX_ACTOR_NAME_LENGTH = 120;

export function effectiveActor(
  actor: ActorInput,
  viewer: ActorInput | null,
): ActorInput {
  if (viewer === null || actor.kind !== "human") {
    return actor;
  }
  return viewer;
}

export function viewerFromRequest(request: Request): ActorInput | null {
  const { headers } = request;
  const rawLogin = headers.get(TAILSCALE_LOGIN_HEADER);
  if (rawLogin === null) return null;

  const login = rawLogin.trim().toLowerCase();
  if (login.length === 0) return null;

  const rawDisplayName = headers.get(TAILSCALE_NAME_HEADER)?.trim() ?? "";
  const candidate = {
    kind: "human" as const,
    key: `human:${login}`,
    name: (rawDisplayName.length > 0 ? rawDisplayName : login).slice(
      0,
      MAX_ACTOR_NAME_LENGTH,
    ),
  };
  const result = ActorInputSchema.safeParse(candidate);
  return result.success ? result.data : null;
}
