export type HnProxyErrorCode =
  | "HN_INVALID_CREDENTIALS"
  | "HN_SESSION_EXPIRED"
  | "HN_RATE_LIMITED"
  | "HN_CAPTCHA_REQUIRED"
  | "HN_ACTION_UNAVAILABLE"
  | "HN_UPSTREAM_ERROR";

export class HnProxyError extends Error {
  readonly code: HnProxyErrorCode;
  readonly fallbackUrl: string | undefined;
  readonly retryAfterSeconds: number | undefined;

  constructor(
    code: HnProxyErrorCode,
    message: string,
    options?: {
      readonly fallbackUrl?: string;
      readonly retryAfterSeconds?: number;
    },
  ) {
    super(message);
    this.name = "HnProxyError";
    this.code = code;
    this.fallbackUrl = options?.fallbackUrl;
    this.retryAfterSeconds = options?.retryAfterSeconds;
  }
}

export type HnLoginResult = {
  readonly username: string;
  readonly cookie: string;
  readonly karma: number | null;
};

export type HnSyncedLists = {
  readonly upvotedIds: readonly number[];
  readonly favoritedIds: readonly number[];
  readonly hiddenIds: readonly number[];
  readonly karma: number | null;
};

export type HnSubmitInput = {
  readonly title: string;
  readonly url?: string | undefined;
  readonly text?: string | undefined;
};

export type HnProxy = {
  readonly loginWithPassword: (
    username: string,
    password: string,
    clientIp: string,
  ) => Promise<HnLoginResult>;
  readonly loginWithCookie: (
    rawCookie: string,
    clientIp: string,
  ) => Promise<HnLoginResult>;
  readonly vote: (
    accountKey: string,
    cookie: string,
    itemId: number,
    direction: "up" | "down" | "un",
  ) => Promise<void>;
  readonly flag: (
    accountKey: string,
    cookie: string,
    itemId: number,
    flagged: boolean,
  ) => Promise<void>;
  readonly vouch: (
    accountKey: string,
    cookie: string,
    itemId: number,
  ) => Promise<void>;
  readonly favorite: (
    accountKey: string,
    cookie: string,
    itemId: number,
    favorited: boolean,
  ) => Promise<void>;
  readonly hide: (
    accountKey: string,
    cookie: string,
    itemId: number,
    hidden: boolean,
  ) => Promise<void>;
  readonly reply: (
    accountKey: string,
    cookie: string,
    parentId: number,
    text: string,
  ) => Promise<{ readonly commentId: number | null }>;
  readonly editComment: (
    accountKey: string,
    cookie: string,
    itemId: number,
    text: string,
  ) => Promise<void>;
  readonly editStory: (
    accountKey: string,
    cookie: string,
    itemId: number,
    input: { readonly title: string; readonly text?: string | undefined },
  ) => Promise<void>;
  readonly deleteComment: (
    accountKey: string,
    cookie: string,
    itemId: number,
  ) => Promise<void>;
  readonly submitStory: (
    accountKey: string,
    cookie: string,
    input: HnSubmitInput,
  ) => Promise<{ readonly itemId: number | null }>;
  readonly syncAccountLists: (
    accountKey: string,
    cookie: string,
    username: string,
  ) => Promise<HnSyncedLists>;
  readonly isCircuitOpen: () => boolean;
};
