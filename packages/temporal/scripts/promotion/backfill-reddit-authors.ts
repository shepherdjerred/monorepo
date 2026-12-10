#!/usr/bin/env bun
/**
 * Backfill the per-author Reddit contact index from replies recorded before
 * it existed, so outreach never contacts those users a second time.
 *
 *   TEMPORAL_NAMESPACE=prod bun scripts/promotion/backfill-reddit-authors.ts [--apply]
 */
import { parseArgs } from "node:util";
import { z } from "zod/v4";
import { promotionSpendDay } from "#activities/promotion/control/budget.ts";
import {
  claimRedditAuthor,
  isContactableRedditAuthor,
  readRedditAuthorContact,
  readRedditReplyRecord,
  readRedditReplyReservations,
} from "#activities/promotion/reddit-outreach/ledger.ts";
import {
  promotionStore,
  type PromotionStore,
} from "#activities/promotion/store.ts";

/** Pacific date of the first commit of the Reddit outreach workflow (#4806). */
export const REDDIT_OUTREACH_FIRST_DAY = "2026-11-21";
const DAY_MS = 24 * 60 * 60 * 1000;
const DayLabel = z.iso.date();
/**
 * Every status the live path keeps an author claim for. A proven no-send also
 * ends blocked, but it released its daily reservation, so the walk never sees it.
 */
const CONTACTED = new Set(["verified", "uncertain", "claimed", "blocked"]);

export type RedditAuthorBackfillCounts = {
  /** Pacific dates with at least one daily reservation. */
  days: number;
  /** Distinct reserved post ids. */
  posts: number;
  /** Posts with a contacted status and an identifiable author. */
  eligible: number;
  /** Author contacts created (or, in a dry run, that would be created). */
  created: number;
  /** Eligible posts whose author already had a held contact. */
  existing: number;
  /** Reserved posts without a record, a contacted status, or an author. */
  skipped: number;
};

/** Daily reservations are keyed by Pacific date labels, iterated in UTC. */
function dayLabels(from: string, to: string) {
  const first = Date.parse(DayLabel.parse(from));
  const last = Date.parse(DayLabel.parse(to));
  if (first > last) throw new Error("--from must not be after --to");
  const days: string[] = [];
  for (let day = first; day <= last; day += DAY_MS)
    days.push(new Date(day).toISOString().slice(0, 10));
  return days;
}

/** The author a reserved reply may have reached, or undefined to skip it. */
async function contactedAuthor(store: PromotionStore, postId: string) {
  const record = await readRedditReplyRecord(store, postId);
  if (
    record === undefined ||
    !CONTACTED.has(record.status) ||
    !isContactableRedditAuthor(record.post.author)
  )
    return;
  return { record, author: record.post.author.trim().toLowerCase() };
}

export async function backfillRedditAuthors(
  store: PromotionStore,
  options: { from: Date; to: Date; apply: boolean },
): Promise<RedditAuthorBackfillCounts> {
  const counts: RedditAuthorBackfillCounts = {
    days: 0,
    posts: 0,
    eligible: 0,
    created: 0,
    existing: 0,
    skipped: 0,
  };
  // In a dry run nothing is written, so remember authors this run would claim.
  const planned = new Set<string>();
  const claim = async ({
    record,
    author,
  }: NonNullable<Awaited<ReturnType<typeof contactedAuthor>>>) => {
    if (options.apply)
      return await claimRedditAuthor(store, author, {
        postId: record.postId,
        occurrenceId: record.occurrenceId,
        claimedAt: record.claimedAt,
      });
    const held =
      planned.has(author) ||
      (await readRedditAuthorContact(store, author)) !== undefined;
    planned.add(author);
    return !held;
  };
  const seen = new Set<string>();
  for (const day of dayLabels(
    options.from.toISOString().slice(0, 10),
    options.to.toISOString().slice(0, 10),
  )) {
    const reservations = await readRedditReplyReservations(store, day);
    if (reservations.length > 0) counts.days++;
    for (const postId of reservations.filter((id) => !seen.has(id))) {
      seen.add(postId);
      counts.posts++;
      const contact = await contactedAuthor(store, postId);
      if (contact === undefined) {
        counts.skipped++;
        continue;
      }
      counts.eligible++;
      counts[(await claim(contact)) ? "created" : "existing"]++;
    }
  }
  return counts;
}

if (import.meta.main) {
  const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: {
      from: { type: "string", default: REDDIT_OUTREACH_FIRST_DAY },
      to: { type: "string" },
      apply: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
    },
  });
  if (values.apply && values["dry-run"])
    throw new Error("Choose either --apply or --dry-run");
  const from = new Date(DayLabel.parse(values.from));
  const to = new Date(DayLabel.parse(values.to ?? promotionSpendDay()));
  const counts = await backfillRedditAuthors(promotionStore(), {
    from,
    to,
    apply: values.apply,
  });
  process.stdout.write(
    `${JSON.stringify({
      dryRun: !values.apply,
      from: values.from,
      to: to.toISOString().slice(0, 10),
      ...counts,
    })}\n`,
  );
}
