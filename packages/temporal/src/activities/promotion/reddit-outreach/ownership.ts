import { Context } from "@temporalio/activity";
import { z } from "zod/v4";
import { withBoundedTemporalReadClient } from "#client";
import { parseTemporalNamespace } from "#shared/infra/temporal-namespace.ts";
import { setRedditAccountHoldMetric } from "#observability/metrics-promotion.ts";
import type { RedditAccountFailureDetail } from "#activities/promotion/access/browser-profile.ts";
import type { PromotionStore } from "#activities/promotion/store.ts";
import { RedditBrowserReadError } from "#activities/promotion/reddit-discovery/browser-reader.ts";
import {
  claimChallengeRecheckSlot,
  claimLoggedOutRecheckSlot,
  mayRecheckAccountHold,
  recordRedditAccountHoldDetail,
} from "./account-hold.ts";
import {
  fenceClosedRedditPublisher,
  parseRedditOwner,
  READ_OWNER_SUFFIX,
} from "./ownership-recovery.ts";

export const RedditAccountStateSchema = z.strictObject({
  owner: z.string().nullable(),
  consecutiveRateLimits: z.number().int().nonnegative().default(0),
  retryAt: z.iso.datetime().nullable().default(null),
  hold: z.enum(["challenge", "logged-out"]).nullable().default(null),
  lastFailureAt: z.iso.datetime().nullable().default(null),
});
const ACCOUNT_KEY = "reddit-outreach/account.json";
type AccountState = z.infer<typeof RedditAccountStateSchema>;
export type RedditAccountFailure = {
  kind: "rate-limit" | "challenge" | "logged-out";
  retryAt?: string | null;
  detail?: RedditAccountFailureDetail | undefined;
  preserveHoldSince?: boolean | undefined;
};
const recordedErrors = new WeakSet<object>();

export class RedditAccountBusy extends Error {}
export class RedditAccountUnavailable extends RedditAccountBusy {
  readonly kind: RedditAccountFailure["kind"];
  readonly retryAt: string | null;
  constructor(kind: RedditAccountFailure["kind"], retryAt: string | null) {
    super(
      kind === "rate-limit"
        ? `Reddit account cooldown is active until ${retryAt ?? "its retry deadline"}`
        : `Reddit account requires operator restoration: ${kind}`,
    );
    this.name = "RedditAccountUnavailable";
    this.kind = kind;
    this.retryAt = retryAt;
  }
}

const INITIAL: AccountState = {
  owner: null,
  consecutiveRateLimits: 0,
  retryAt: null,
  hold: null,
  lastFailureAt: null,
};

function readAccount(store: PromotionStore, signal?: AbortSignal) {
  return store.read(ACCOUNT_KEY, RedditAccountStateSchema, signal);
}

export async function readRedditPromotionAccount(store: PromotionStore) {
  const account = await readAccount(store);
  return account?.value ?? { ...INITIAL };
}

export function assertRedditPromotionAccountAvailable(
  state: AccountState,
  now = Date.now(),
) {
  if (state.hold !== null) throw new RedditAccountUnavailable(state.hold, null);
  if (state.retryAt !== null && Date.parse(state.retryAt) > now)
    throw new RedditAccountUnavailable("rate-limit", state.retryAt);
}

async function updateAccount(
  store: PromotionStore,
  change: (state: AccountState) => AccountState,
) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await store.read(ACCOUNT_KEY, RedditAccountStateSchema);
    const next = RedditAccountStateSchema.parse(
      change(current?.value ?? { ...INITIAL }),
    );
    if (await store.put(ACCOUNT_KEY, next, current?.etag)) return next;
  }
  throw new Error("Concurrent Reddit account state update did not settle");
}

export async function recordRedditAccountFailure(
  store: PromotionStore,
  failure: RedditAccountFailure,
  now = Date.now(),
) {
  const observedAt = new Date(now).toISOString();
  const detailRecord: { observedAt: string | null } = { observedAt: null };
  const next = await updateAccount(store, (state) => {
    if (failure.kind !== "rate-limit") {
      const keepSince =
        failure.preserveHoldSince === true &&
        state.hold === failure.kind &&
        state.lastFailureAt !== null;
      detailRecord.observedAt = keepSince ? null : observedAt;
      return {
        ...state,
        hold: failure.kind,
        lastFailureAt: keepSince ? state.lastFailureAt : observedAt,
      };
    }
    detailRecord.observedAt = null;
    const count = state.consecutiveRateLimits + 1;
    const exposed =
      failure.retryAt == null ? Number.NaN : Date.parse(failure.retryAt);
    const deadline =
      Number.isFinite(exposed) && exposed > now
        ? exposed
        : now + Math.min(6 * 60, 30 * 2 ** Math.min(count - 1, 4)) * 60_000;
    const previous = state.retryAt === null ? 0 : Date.parse(state.retryAt);
    return {
      ...state,
      consecutiveRateLimits: count,
      retryAt: new Date(Math.max(previous, deadline)).toISOString(),
      lastFailureAt: observedAt,
    };
  });
  setRedditAccountHoldMetric(next.hold);
  if (
    detailRecord.observedAt !== null &&
    failure.kind !== "rate-limit" &&
    next.hold === failure.kind
  ) {
    await recordRedditAccountHoldDetail(store, {
      hold: failure.kind,
      observedAt: detailRecord.observedAt,
      detail: failure.detail,
    });
  }
  return next;
}

/** A successful read cannot erase an active deadline or an operator-only hold. */
export async function recordRedditAccountSuccess(
  store: PromotionStore,
  now = Date.now(),
) {
  return await updateAccount(store, (state) =>
    state.hold !== null ||
    (state.retryAt !== null && Date.parse(state.retryAt) > now)
      ? state
      : { ...state, consecutiveRateLimits: 0, retryAt: null },
  );
}

export function markRedditAccountFailureRecorded(error: object) {
  recordedErrors.add(error);
}

export async function recordRedditAccountError(
  store: PromotionStore,
  error: unknown,
  now = Date.now(),
  options?: {
    preserveHoldSince?: boolean | undefined;
    detail?: RedditAccountFailureDetail | undefined;
  },
) {
  if (!(error instanceof RedditBrowserReadError) || recordedErrors.has(error))
    return;
  if (
    error.kind === "page" ||
    error.kind === "cursor" ||
    error.kind === "composer-challenge"
  )
    return;
  await recordRedditAccountFailure(
    store,
    {
      kind: error.kind === "identity" ? "logged-out" : error.kind,
      retryAt: error.retryAt,
      preserveHoldSince: options?.preserveHoldSince,
      detail: {
        ...options?.detail,
        signal: options?.detail?.signal ?? error.signal,
        message: options?.detail?.message ?? error.message,
      },
    },
    now,
  );
  recordedErrors.add(error);
}

/** A lost worker leaves the account held until its execution is inspected. */
export async function withRedditPromotionAccount<T>(
  store: PromotionStore,
  owner: string,
  task: () => Promise<T>,
): Promise<T> {
  const current = await readAccount(store);
  assertRedditPromotionAccountAvailable(current?.value ?? INITIAL);
  if (current?.value.owner !== undefined && current.value.owner !== null)
    throw new RedditAccountBusy(
      "The Reddit promotion account is already owned",
    );
  if (
    !(await store.put(
      ACCOUNT_KEY,
      { ...(current?.value ?? INITIAL), owner },
      current?.etag,
    ))
  )
    throw new RedditAccountBusy(
      "The Reddit promotion account was claimed concurrently",
    );
  try {
    return await task();
  } catch (error) {
    await recordRedditAccountError(store, error);
    throw error;
  } finally {
    await releaseRedditPromotionAccount(store, owner);
  }
}

/** Only operations that cannot submit a Reddit post or reply use this owner. */
export function withRedditPromotionAccountRead<T>(
  store: PromotionStore,
  occurrenceId: string,
  read: () => Promise<T>,
): Promise<T> {
  return withRedditPromotionAccount(
    store,
    `${occurrenceId}${READ_OWNER_SUFFIX}`,
    read,
  );
}

export async function reconcileClosedRedditOwner(
  store: PromotionStore,
  ownerClosed: (workflowId: string, runId: string) => Promise<boolean>,
  signal?: AbortSignal,
): Promise<string | null> {
  const current = await readAccount(store, signal);
  if (current === undefined) return null;
  const { owner } = current.value;
  if (owner === null) return null;
  const execution = parseRedditOwner(owner);
  if (
    execution === undefined ||
    !(await ownerClosed(execution.workflowId, execution.runId))
  )
    return null;
  if (execution.kind !== "read") {
    const observed = await readAccount(store, signal);
    if (observed?.etag !== current.etag) return null;
    if (!(await fenceClosedRedditPublisher(store, owner, execution, signal)))
      return null;
  }

  return (await store.put(
    ACCOUNT_KEY,
    { ...current.value, owner: null },
    current.etag,
    signal,
  ))
    ? owner
    : null;
}

export async function recoverClosedRedditOwner(
  store: PromotionStore,
  signal: AbortSignal,
) {
  const context = Context.current();
  const namespace = parseTemporalNamespace(context.info.namespace);
  const owner = await reconcileClosedRedditOwner(
    store,
    async (workflowId, runId) => {
      const lookupSignal = AbortSignal.any([signal, AbortSignal.timeout(4000)]);
      try {
        const { closeTime } = await withBoundedTemporalReadClient(
          namespace,
          4000,
          (client) =>
            client.connection.withAbortSignal(lookupSignal, () =>
              client.workflow.getHandle(workflowId, runId).describe(),
            ),
          { connectTimeout: 4000 },
        );
        return closeTime !== undefined;
      } catch {
        context.log.warn("Could not verify a Reddit account owner", {
          workflowId,
          runId,
        });
        return false;
      }
    },
    signal,
  );
  if (owner !== null)
    context.log.info("Released a closed Reddit account owner", { owner });
}

async function releaseRedditPromotionAccount(
  store: PromotionStore,
  owner: string,
) {
  await updateAccount(store, (held) => {
    if (held.owner !== owner)
      throw new Error("Reddit account ownership changed during execution");
    return { ...held, owner: null };
  });
}

type RedditAccountRestoration = {
  store: PromotionStore;
  owner: string;
  reason: string;
  verify: (context: { preserveHoldSince: boolean }) => Promise<void>;
  now?: () => number;
};

/**
 * Recheck a held Reddit session read-only on a conservative schedule:
 * every 30 minutes for logged-out holds, and capped 1h -> 2h -> 6h (max 3
 * probes per hold episode) for challenge holds before remaining operator-only.
 */
export async function recheckRedditAccountHold(
  input: RedditAccountRestoration,
) {
  const now = input.now?.() ?? Date.now();
  const state = await readRedditPromotionAccount(input.store);
  if (
    state.owner !== null ||
    (state.retryAt !== null && Date.parse(state.retryAt) > now) ||
    !mayRecheckAccountHold(state, now)
  )
    return;
  if (state.hold === "logged-out") {
    if (!(await claimLoggedOutRecheckSlot(input.store, now))) return;
  } else if (state.hold === "challenge" && state.lastFailureAt !== null) {
    if (
      !(await claimChallengeRecheckSlot(input.store, state.lastFailureAt, now))
    )
      return;
  } else {
    return;
  }
  await restoreRedditPromotionAccount({ ...input, automatic: true });
}

/** Release a hold only after the existing account passes a signed-in read. */
export async function restoreRedditPromotionAccount(
  input: RedditAccountRestoration & { automatic?: true },
) {
  const reason = z.string().trim().min(10).max(1000).parse(input.reason);
  const owner = z.string().min(1).parse(input.owner);
  const readOwner = `${owner}${READ_OWNER_SUFFIX}`;
  const now = input.now ?? Date.now;
  const previous = await updateAccount(input.store, (state) => {
    if (state.owner !== null)
      throw new RedditAccountBusy(
        "Cannot restore an actively owned Reddit account",
      );
    if (state.retryAt !== null && Date.parse(state.retryAt) > now())
      throw new RedditAccountUnavailable("rate-limit", state.retryAt);
    if (input.automatic && !mayRecheckAccountHold(state, now()))
      throw new RedditAccountBusy(
        "Reddit account changed before session verification",
      );
    return { ...state, owner: readOwner };
  });
  const preserveHoldSince =
    input.automatic === true && previous.hold === "challenge";
  try {
    await input.verify({ preserveHoldSince });
    const audit = {
      owner,
      reason,
      observedAt: new Date(now()).toISOString(),
      previousHold: previous.hold,
      previousRetryAt: previous.retryAt,
      account: "the_storm_mc",
    };
    if (
      !(await input.store.put(
        `reddit-outreach/account-restorations/${encodeURIComponent(owner)}.json`,
        audit,
        undefined,
      ))
    )
      throw new Error("Reddit restoration audit already exists");
    const restored = await updateAccount(input.store, (state) => {
      if (state.owner !== readOwner)
        throw new Error("Reddit restoration lost account ownership");
      if (state.retryAt !== null && Date.parse(state.retryAt) > now())
        throw new RedditAccountUnavailable("rate-limit", state.retryAt);
      if (
        input.automatic &&
        (state.hold !== previous.hold ||
          state.lastFailureAt !== previous.lastFailureAt)
      )
        throw new RedditAccountBusy(
          "Reddit account changed during session verification",
        );
      return { ...state, hold: null, retryAt: null, consecutiveRateLimits: 0 };
    });
    setRedditAccountHoldMetric(null);
    return restored;
  } catch (error) {
    await recordRedditAccountError(input.store, error, now(), {
      preserveHoldSince,
      detail: { source: "reddit-account-restore", occurrenceId: owner },
    });
    throw error;
  } finally {
    await releaseRedditPromotionAccount(input.store, readOwner);
  }
}
