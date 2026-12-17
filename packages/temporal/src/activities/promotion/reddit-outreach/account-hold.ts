import { z } from "zod/v4";
import { promotionPublicUrl } from "#activities/promotion/redaction.ts";
import type { RedditAccountFailureDetail } from "#activities/promotion/access/browser-profile.ts";
import type { PromotionStore } from "#activities/promotion/store.ts";

const RedditAccountHoldSignalSchema = z.enum([
  "site-challenge",
  "visible-recaptcha",
  "logged-out",
  "wrong-account",
]);
type RedditAccountHoldSignal = z.infer<typeof RedditAccountHoldSignalSchema>;
type RedditAccountHoldDetail = {
  source: string;
  url: string | null;
  signal: RedditAccountHoldSignal;
  message: string;
};

const HOLD_DETAIL_KEY = "reddit-outreach/account-hold-detail.json";
const SESSION_RECHECK_KEY = "reddit-outreach/session-recheck-at.json";
const CHALLENGE_RECHECK_KEY = "reddit-outreach/challenge-recheck.json";

export const REDDIT_SESSION_RECHECK_MS = 30 * 60_000;
export const CHALLENGE_RECHECK_DELAYS_MS = [
  60 * 60_000,
  120 * 60_000,
  360 * 60_000,
] as const;

const SessionRecheckAtSchema = z.iso.datetime();
const ChallengeRecheckSchema = z.strictObject({
  holdSince: z.iso.datetime(),
  attempts: z.number().int().nonnegative(),
  lastAttemptAt: z.iso.datetime(),
});

export const StoredRedditAccountHoldDetailSchema = z.strictObject({
  hold: z.enum(["challenge", "logged-out"]),
  observedAt: z.iso.datetime(),
  source: z.string().min(1).max(200),
  occurrenceId: z.string().min(1).max(300).nullable(),
  url: z.string().min(1).max(500).nullable(),
  signal: RedditAccountHoldSignalSchema,
  message: z.string().min(1).max(500),
});

function normalizeHoldSignal(
  hold: "challenge" | "logged-out",
  signal: RedditAccountFailureDetail["signal"],
): RedditAccountHoldSignal {
  if (signal !== undefined && signal !== "rate-limit") {
    const parsed = RedditAccountHoldSignalSchema.safeParse(signal);
    if (parsed.success) return parsed.data;
  }
  return hold === "challenge" ? "site-challenge" : "logged-out";
}

function sanitizeHoldUrl(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null || raw.trim() === "") return null;
  try {
    const parsed = new URL(promotionPublicUrl(raw));
    return `${parsed.origin}${parsed.pathname}`.slice(0, 500);
  } catch {
    return null;
  }
}

function defaultHoldMessage(hold: "challenge" | "logged-out"): string {
  return hold === "challenge"
    ? "Reddit requires a browser security challenge"
    : "Reddit browser is not signed in as the configured outreach account";
}

export async function recordRedditAccountHoldDetail(
  store: PromotionStore,
  input: {
    hold: "challenge" | "logged-out";
    observedAt: string;
    detail?: RedditAccountFailureDetail | undefined;
  },
): Promise<void> {
  const source =
    (input.detail?.source ?? "reddit-account").trim().slice(0, 200) ||
    "reddit-account";
  const occurrenceId =
    input.detail?.occurrenceId == null ||
    input.detail.occurrenceId.trim() === ""
      ? null
      : input.detail.occurrenceId.trim().slice(0, 300);
  const message =
    (input.detail?.message ?? defaultHoldMessage(input.hold))
      .trim()
      .slice(0, 500) || defaultHoldMessage(input.hold);
  const next = StoredRedditAccountHoldDetailSchema.parse({
    hold: input.hold,
    observedAt: input.observedAt,
    source,
    occurrenceId,
    url: sanitizeHoldUrl(input.detail?.url),
    signal: normalizeHoldSignal(input.hold, input.detail?.signal),
    message,
  });
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await store.read(
      HOLD_DETAIL_KEY,
      StoredRedditAccountHoldDetailSchema,
    );
    if (
      current !== undefined &&
      Date.parse(current.value.observedAt) > Date.parse(next.observedAt)
    )
      return;
    if (await store.put(HOLD_DETAIL_KEY, next, current?.etag)) return;
  }
}

export async function readRedditAccountHoldDetail(
  store: PromotionStore,
  account: {
    hold: "challenge" | "logged-out" | null;
    lastFailureAt: string | null;
  },
): Promise<RedditAccountHoldDetail | null> {
  if (account.hold === null || account.lastFailureAt === null) return null;
  const stored = await store.read(
    HOLD_DETAIL_KEY,
    StoredRedditAccountHoldDetailSchema,
  );
  if (stored === undefined) return null;
  if (
    stored.value.hold !== account.hold ||
    stored.value.observedAt !== account.lastFailureAt
  )
    return null;
  return {
    source: stored.value.source,
    url: stored.value.url,
    signal: stored.value.signal,
    message: stored.value.message,
  };
}

export function mayRecheckAccountHold(
  state: {
    hold: "challenge" | "logged-out" | null;
    lastFailureAt: string | null;
  },
  now: number,
): boolean {
  if (state.hold === "logged-out") {
    const lastFailure =
      state.lastFailureAt === null ? 0 : Date.parse(state.lastFailureAt);
    return now >= lastFailure + REDDIT_SESSION_RECHECK_MS;
  }
  if (state.hold === "challenge" && state.lastFailureAt !== null) {
    return (
      now >= Date.parse(state.lastFailureAt) + CHALLENGE_RECHECK_DELAYS_MS[0]
    );
  }
  return false;
}

export async function claimLoggedOutRecheckSlot(
  store: PromotionStore,
  now: number,
): Promise<boolean> {
  const prior = await store.read(SESSION_RECHECK_KEY, SessionRecheckAtSchema);
  if (
    prior !== undefined &&
    now < Date.parse(prior.value) + REDDIT_SESSION_RECHECK_MS
  )
    return false;
  return await store.put(
    SESSION_RECHECK_KEY,
    new Date(now).toISOString(),
    prior?.etag,
  );
}

export async function claimChallengeRecheckSlot(
  store: PromotionStore,
  holdSince: string,
  now: number,
): Promise<boolean> {
  const prior = await store.read(CHALLENGE_RECHECK_KEY, ChallengeRecheckSchema);
  const current =
    prior?.value.holdSince === holdSince ? prior.value : undefined;
  const attempts = current?.attempts ?? 0;
  const delay = CHALLENGE_RECHECK_DELAYS_MS[attempts];
  if (delay === undefined) return false;
  const anchor = Date.parse(current?.lastAttemptAt ?? holdSince);
  if (!Number.isFinite(anchor) || now < anchor + delay) return false;
  return await store.put(
    CHALLENGE_RECHECK_KEY,
    {
      holdSince,
      attempts: attempts + 1,
      lastAttemptAt: new Date(now).toISOString(),
    },
    prior?.etag,
  );
}
