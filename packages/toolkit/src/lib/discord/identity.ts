import { parseArgs } from "node:util";
import { z } from "zod";

// A leaf module: the credential rules and the CLI entry import it, so it must
// not pull in the daemon protocol or its paths.

/**
 * Accounts with a daemon of their own. Each has its own token, directory and
 * socket, so a request for one can never be answered by the other. Commands
 * without a named identity keep using the default daemon.
 */
export const NamedIdentitySchema = z.enum(["storm", "me"]);
export type NamedIdentity = z.infer<typeof NamedIdentitySchema>;

export const IdentityKindSchema = z.enum(["bot", "user"]);
export type IdentityKind = z.infer<typeof IdentityKindSchema>;

type NamedIdentitySpec = {
  /** The only credential its daemon ever receives; see `credential-registry.ts`. */
  readonly credential: string;
  readonly kind: IdentityKind;
  readonly label: string;
  /** Login is refused when the token belongs to any other account. */
  readonly expectedUserId?: string;
};

export const NAMED_IDENTITIES: Readonly<
  Record<NamedIdentity, NamedIdentitySpec>
> = {
  storm: {
    credential: "DISCORD_STORM_BOT_TOKEN",
    kind: "bot",
    label: "The Storm's bot",
    // "Server Bridge", declared in homelab/src/tofu/discord/desired-state.json.
    expectedUserId: "1119453338468089868",
  },
  me: {
    credential: "DISCORD_ME_USER_TOKEN",
    kind: "user",
    label: "Jerred's own account",
  },
};

type IdentityTarget = {
  /** Named daemon to use; undefined is the default daemon. */
  readonly identity: NamedIdentity | undefined;
  readonly as: IdentityKind | undefined;
};

/** `--as storm|me` picks a daemon; `--as bot|user` picks within the default one. */
export function parseIdentityTarget(raw: string | undefined): IdentityTarget {
  if (raw === undefined) return { identity: undefined, as: undefined };
  const named = NamedIdentitySchema.safeParse(raw);
  if (named.success) {
    return { identity: named.data, as: NAMED_IDENTITIES[named.data].kind };
  }
  const kind = IdentityKindSchema.safeParse(raw);
  if (kind.success) return { identity: undefined, as: kind.data };
  throw new Error(`--as must be storm, me, bot or user (got "${raw}")`);
}

/** The named identity a command line selects, before its command parses it. */
export function namedIdentityFromArgs(
  args: readonly string[],
): NamedIdentity | undefined {
  const { values } = parseArgs({
    args: [...args],
    options: { as: { type: "string" } },
    allowPositionals: true,
    strict: false,
  });
  const named = NamedIdentitySchema.safeParse(values.as);
  return named.success ? named.data : undefined;
}

function oneLineReason(cause: unknown): string {
  return (cause instanceof Error ? cause.message : String(cause))
    .replace(/^toolkit: /u, "")
    .replaceAll(/\s+/gu, " ")
    .trim();
}

/** Neither default token resolved; the default daemon needs at least one. */
export function missingDefaultTokensError(causes: readonly unknown[]): Error {
  const reasons = new Set(causes.map((cause) => oneLineReason(cause)));
  return new Error(
    `toolkit: the default Discord identities (bot, user) have no usable token: ${[...reasons].join(" ")} For another account pass --as storm or --as me.`,
  );
}

export function missingIdentityTokenError(
  identity: NamedIdentity,
  cause: unknown,
): Error {
  return new Error(
    `toolkit: Discord identity "${identity}" (${NAMED_IDENTITIES[identity].label}) has no usable token: ${oneLineReason(cause)}`,
    { cause },
  );
}
