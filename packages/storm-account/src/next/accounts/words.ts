import type { Message } from "#account/next/frame/notice.tsx";
import type { PendingChange } from "#account/web/trpc.ts";

type Preview = NonNullable<PendingChange["preview"]>;
type Method = Preview["yours"][number];
export type Kind = Method["kind"];

export const KIND_NAMES: Readonly<Record<Kind, string>> = {
  minecraft: "Minecraft",
  discord: "Discord",
  forum: "Forum",
};

/** "Discord made_up", or only "Discord" where the name isn't shown. */
export function nameOf({ kind, name }: Method): string {
  return name === null ? KIND_NAMES[kind] : `${KIND_NAMES[kind]} ${name}`;
}

function listOf(methods: readonly Method[]): string {
  return new Intl.ListFormat("en").format(
    methods.map((method) => nameOf(method)),
  );
}

/** What `?connect=` says about the last step. */
export const CONNECT_RESULTS: ReadonlyMap<string, Message> = new Map(
  Object.entries({
    start: {
      title: "Start again",
      text: "No change is waiting in this browser. See below for what your account has now.",
    },
    expired: {
      title: "That link doesn't work any more",
      text: "It has expired or was already used. If you still need one, get a new one.",
    },
    wrong: {
      title: "That account isn't part of this change",
      text: "Use the one this page asks for. Nothing has changed.",
    },
    different: {
      title: "That is a different account",
      text: "This change already has another account's proof. Start again to use this one. Nothing has changed.",
    },
  }),
);

/** It ran out, or another tab finished or cancelled it. The server can't say which. */
export const LAPSED: Message = {
  title: "This change is no longer open here",
  text: "See below for what your account has now.",
};

export const START_PROBLEMS: ReadonlyMap<string, Message> = new Map(
  Object.entries({
    "kind-taken": {
      title: "Already connected",
      text: "Your account has one of these. Remove it first to use another.",
    },
    "not-linked": {
      title: "Already removed",
      text: "Your account doesn't have it any more.",
    },
    "last-sign-in": {
      title: "That is your only way to sign in",
      text: "Connect another one first. Nothing has changed.",
    },
  }),
);

const MINECRAFT_STAYS =
  "Browsers signed in from Minecraft stay signed in. To sign those out too, sign in from Minecraft first.";

/**
 * What signing out does from here. Only Minecraft signs out everything, so that
 * nobody else can keep a player from getting their account back.
 */
export const SIGN_OUT = {
  everywhere: {
    name: "Sign out everywhere",
    text: "Signs out every browser and phone, this one too. Use it if you shared a link or lost a device. Your accounts stay connected.",
    ask: "You will have to sign in again on every device, this one too.",
  },
  "all-but-minecraft": {
    name: "Sign out browsers that used Discord",
    text: `Signs out every browser that signed in with Discord, this one too. ${MINECRAFT_STAYS}`,
    ask: `You will have to sign in again on each of them, this one too. ${MINECRAFT_STAYS}`,
  },
} as const;

export const SIGNED_OUT = {
  everywhere: {
    title: "You're signed out everywhere",
    text: "Sign-in links you asked for before now don't work any more either.",
    good: true,
  },
  "all-but-minecraft": {
    title: "Browsers that used Discord are signed out",
    text: MINECRAFT_STAYS,
    good: true,
  },
  "not-signed-in": {
    title: "This browser was already signed out",
    text: "No other browser was signed out just now. Sign in again to do that.",
  },
} as const satisfies Record<string, Message>;

/** What became of a confirmed change. */
export function outcomeOf(status: string, kind: Kind): Message {
  const name = KIND_NAMES[kind];
  switch (status) {
    case "linked":
      return {
        title: `${name} is connected`,
        text: "You can sign in with it from now on.",
        good: true,
      };
    case "merged":
      return {
        title: "Your accounts are merged",
        text: "You can sign in with any of the accounts below.",
        good: true,
      };
    case "unlinked":
      return {
        title: `${name} is removed`,
        text: "It can't be used to sign in to your account any more.",
        good: true,
      };
    case "last-sign-in":
      return {
        title: "That is your only way to sign in",
        text: "Connect another one first. Nothing has changed.",
      };
    case "changed":
      return {
        title: "Something changed meanwhile",
        text: "Nothing was done. Look at the change again before you confirm it.",
      };
    default:
      return LAPSED;
  }
}

/** Exactly what confirming does, and the name of its button. */
export function explain(
  { outcome, yours, theirs, conflicts }: Preview,
  kind: Kind,
  signedInWith: Kind,
): { title: string; lines: string[]; confirm: string | null } {
  const name = KIND_NAMES[kind];
  switch (outcome) {
    case "link":
      return {
        title: `Connect ${listOf(theirs)}?`,
        lines: [
          `Your account has ${listOf(yours)}. It gets ${listOf(theirs)} too, and either one signs you in.`,
          "Every other browser signed in to your account will be signed out.",
        ],
        confirm: `Connect ${name}`,
      };
    case "merge":
      return {
        title: "Merge two accounts?",
        lines: [
          `${listOf(theirs)} already ${theirs.length === 1 ? "has" : "have"} an account of ${theirs.length === 1 ? "its" : "their"} own.`,
          `The two become one account with ${listOf([...yours, ...theirs])}. Any of them signs you in.`,
          "Every other browser signed in to either account will be signed out.",
        ],
        confirm: "Merge accounts",
      };
    case "unlink": {
      const removed = yours.filter((method) => method.kind === kind);
      return {
        title: `Remove ${listOf(removed)}?`,
        lines: [
          `It can't be used to sign in to your account any more. ${listOf(yours.filter((method) => method.kind !== kind))} stays.`,
          signedInWith === kind
            ? "Every browser signed in to your account will be signed out, including this one."
            : "Every other browser signed in to your account will be signed out.",
        ],
        confirm: `Remove ${name}`,
      };
    }
    case "kind-conflict": {
      const both = new Intl.ListFormat("en").format(
        conflicts.map((conflict) => KIND_NAMES[conflict]),
      );
      return {
        title: "These accounts can't be merged",
        lines: [
          `Both have ${both}, and an account can have only one. Remove it from one of them first.`,
          "Nothing has changed.",
        ],
        confirm: null,
      };
    }
    case "forum-unsupported":
      return {
        title: "These accounts can't be merged yet",
        lines: [
          "One of them has a forum account, which can't be moved yet.",
          "Nothing has changed.",
        ],
        confirm: null,
      };
  }
}
