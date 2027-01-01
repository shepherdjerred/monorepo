import type { IdentityKind } from "./identity.ts";
import type { FreshSession } from "./sessions.ts";

/** A sign-in method as its owner sees it. A Discord ID is never included. */
export type Method = {
  kind: IdentityKind;
  name: string | null;
  /** The forum's public number for a forum user who was just proven. */
  userNumber?: string;
};

export type AccountOverview = {
  methods: (Method & { canUnlink: boolean })[];
  /**
   * This very sign-in created the account, from Discord. Someone who expected
   * their old account may be signed in to a different Discord.
   */
  startedWithDiscord: boolean;
  /** What this session signed in with. Removing it ends this session too. */
  signedInWith: IdentityKind;
};

/** Nothing changed, because the caller did not show it may act. */
export type Unconfirmed = {
  status:
    | "signed-out"
    /** The proof of the caller's own account was refused. */
    | "confirmation-refused";
};

export type LinkResult =
  | { status: "linked"; session: FreshSession }
  | Unconfirmed
  | {
      status:
        | "proof-refused"
        | "already-linked"
        /** Another account holds this identity. The same proofs can merge them. */
        | "identity-taken"
        /** This account already holds a different identity of this kind. */
        | "kind-taken";
    };

export type UnlinkResult =
  | Unconfirmed
  /** `session` is null if the caller signed in with what was removed. */
  | { status: "unlinked"; session: FreshSession | null }
  | { status: "not-linked" }
  | { status: "last-sign-in" };

export type MergeResult =
  | { status: "merged"; session: FreshSession }
  | { status: "kind-conflict"; kinds: IdentityKind[] }
  | Unconfirmed
  | { status: "proof-refused" | "same-account" | "unknown-identity" };

/** Which browsers were signed out. */
export type SignOutResult =
  | "everywhere"
  | "all-but-minecraft"
  /** Those that used the forum, on an account with another way to sign in. */
  | "only-forum"
  | "not-signed-in";
