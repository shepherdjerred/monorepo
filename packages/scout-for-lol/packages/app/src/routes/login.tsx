import { useSearchParams } from "react-router";
import { ArtStage, SkyOverLand } from "@scout-for-lol/design-system/art";
import { Chip } from "@scout-for-lol/design-system/components/surfaces/chip";
import { trackOutboundClick } from "#src/lib/analytics.ts";

/** Decoration for a reader Scout does not know yet: the highlighted trails. */
const SKY = [{ id: "you", value: 1, you: true }];

/**
 * The "Sign in with Discord" anchor points at the backend's
 * /api/auth/discord/start route. That route mints the OAuth state
 * nonce, sets the pre-auth cookie, and 302s the browser to Discord —
 * all without the SPA touching any token material.
 */
export function Login() {
  const [params] = useSearchParams();
  const returnTo = params.get("returnTo") ?? "/app/";
  const error = params.get("error");

  const startUrl = `/api/auth/discord/start?returnTo=${encodeURIComponent(returnTo)}`;

  return (
    <div className="scout-login">
      <ArtStage
        aria-labelledby="login-title"
        className="scout-login__stage"
        art={<SkyOverLand people={SKY} />}
      >
        <h1
          id="login-title"
          className="scout-login__title"
          data-page-title="Sign in"
        >
          Your League games, and your friends&apos;
        </h1>
        {error !== null && (
          <p className="scout-login__error" role="alert">
            {describeError(error)}
          </p>
        )}
        <div className="scout-login__providers">
          <Chip
            variant="go"
            href={startUrl}
            onClick={(clickEvent) => {
              trackOutboundClick(clickEvent, "login_click", startUrl);
            }}
          >
            Sign in with Discord
          </Chip>
        </div>
      </ArtStage>
    </div>
  );
}

function describeError(error: string): string {
  switch (error) {
    case "state_mismatch":
      return "Discord sign-in expired or was tampered with. Please try again.";
    case "access_denied":
      return "You denied Scout access. To use the web UI, sign in again and approve.";
    default:
      return `Discord sign-in error: ${error}`;
  }
}
