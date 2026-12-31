import configuration from "#src/configuration.ts";
import { flagUserOf } from "#src/configuration/flag-user.ts";
import type { ExtendedPrismaClient } from "#src/database/index.ts";
import { accountIds } from "#src/database/identity/account.ts";
import { isPolicyEnabled } from "#src/configuration/flags.ts";
import {
  DEV_PLACEHOLDER,
  scoutReleaseVersion,
} from "@scout-for-lol/data/build-identity.ts";
import { SESSION_COOKIE } from "#src/trpc/context.ts";
import { verifySession } from "#src/trpc/jwt.ts";

function sessionCookie(request: Request): string | undefined {
  const cookieHeader = request.headers.get("Cookie");
  if (cookieHeader === null) {
    return undefined;
  }
  for (const part of cookieHeader.split(";")) {
    const [name, value] = part.trim().split("=", 2);
    if (name === SESSION_COOKIE && value !== undefined) {
      try {
        return decodeURIComponent(value);
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

async function canViewContractMismatch(
  request: Request,
  db: ExtendedPrismaClient,
): Promise<boolean> {
  const session = sessionCookie(request);
  if (session === undefined || session.length === 0) {
    return false;
  }
  const claims = await verifySession(session);
  if (claims === null) return false;
  const user = flagUserOf(await accountIds(db, claims.sub));
  return await isPolicyEnabled("debug", { user });
}

/**
 * Body of GET /api/version — the deploy identity of this backend process.
 *
 * `version` is the human-facing `2.0.0-<build>` label (image bakes stamp the
 * raw `CI_RELEASE_NUMBER`; `gitSha` remains the commit). The backend is
 * content-gated, so this legitimately lags the site's build number in a
 * healthy release pair. `contractHash` fingerprints the tRPC contract
 * sources (packages/scout-for-lol/scripts/contract-hash.ts); the SPA
 * compares it against its own baked hash and nudges a reload on mismatch —
 * version equality is NOT the compatibility signal, the hash is.
 */
export function versionBody(): {
  version: string;
  gitSha: string;
  contractHash: string;
} {
  return {
    version: scoutReleaseVersion(configuration.version),
    gitSha: configuration.gitSha,
    contractHash: configuration.contractHash,
  };
}

/**
 * Handler for GET /api/version. Unauthenticated by design (it exposes only
 * build metadata) and `no-store` so open tabs always see the live backend,
 * not a cached identity. `corsHeaders` comes from the server's
 * `corsHeadersFor(request)` so the SPA origin can read it cross-origin in
 * dev.
 */
export async function handleVersion(
  request: Request,
  corsHeaders: Record<string, string>,
  db: ExtendedPrismaClient,
): Promise<Response> {
  const canView = await canViewContractMismatch(request, db);
  const body = versionBody();
  return Response.json(
    {
      ...body,
      // The contract-mismatch banner is an owner-only developer diagnostic.
      // A pre-owner-gating SPA bundle still open across a redeploy ignores
      // `canViewContractMismatch` and renders its banner from `contractHash`
      // alone, so owner-gating on the client is not enough. Hand non-owners
      // the client's no-mismatch sentinel as the hash: every bundle
      // generation (new gated chip and legacy full-width banner) then treats
      // it as "no mismatch" and stays silent. Owners get the real hash.
      contractHash: canView ? body.contractHash : DEV_PLACEHOLDER,
      canViewContractMismatch: canView,
    },
    {
      headers: { "Cache-Control": "no-store", ...corsHeaders },
    },
  );
}
