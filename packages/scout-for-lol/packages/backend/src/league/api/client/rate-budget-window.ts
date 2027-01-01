/** One of Riot's fixed windows as the ledger knows it. */
export type WindowState = {
  limit: number;
  count: number;
  /** When `count` was learned. */
  countedAt: number;
  /** Responses to this ledger's crawl requests counted in this window. */
  crawlCount: number;
  /**
   * Latest instant the window can still be running. Riot windows start at an
   * unseen first request, so this is estimated from the first observation of
   * the window and is never earlier than the true reset.
   */
  resetAt: number;
  /** When this window was first seen, and the count the one before it reached. */
  openedAt: number;
  previousCount: number;
};

export type WindowAnswer = {
  windowSeconds: number;
  count: number;
  limit: number;
};

/** Whose request an answer belongs to, and when it was sent and arrived. */
type AnsweredRequest = {
  now: number;
  sentAt: number;
  byCrawl: boolean;
};

/**
 * One answer's count, taken into what is known of its window.
 *
 * With several requests in flight, answers overtake each other: one sent
 * earlier can arrive later, with an older count. Taking that lower count for a
 * new window would forget what each class has used and move the reset later, so
 * an answer sent before the known count was learned is checked for being late:
 *
 * - Just below the known count, it is this window's: the higher count stands
 *   and the request still counts for its class. A new window's count starts
 *   near zero, so one below half is a new window.
 * - Sent before this window was first seen, and with a count like the one the
 *   window before it reached, it is from that window and teaches nothing.
 */
export function takeAnswer(
  previous: WindowState | undefined,
  answer: WindowAnswer,
  request: AnsweredRequest,
): WindowState {
  const { now, sentAt } = request;
  const { limit, count } = answer;
  const own = request.byCrawl ? 1 : 0;
  if (previous === undefined || now >= previous.resetAt) {
    return newWindow(answer, request, previous?.count ?? 0);
  }
  const fromWindowBefore =
    sentAt < previous.openedAt &&
    count > previous.count &&
    previous.previousCount > 0 &&
    count >= previous.previousCount / 2;
  if (fromWindowBefore) return previous;
  if (count >= previous.count) {
    return {
      ...previous,
      limit,
      count,
      countedAt: now,
      crawlCount: previous.crawlCount + own,
    };
  }
  const late = sentAt < previous.countedAt && count >= previous.count / 2;
  return late
    ? { ...previous, crawlCount: previous.crawlCount + own }
    : newWindow(answer, request, previous.count);
}

function newWindow(
  answer: WindowAnswer,
  request: AnsweredRequest,
  previousCount: number,
): WindowState {
  return {
    limit: answer.limit,
    count: answer.count,
    countedAt: request.now,
    crawlCount: request.byCrawl ? 1 : 0,
    resetAt: request.now + answer.windowSeconds * 1000,
    openedAt: request.now,
    previousCount,
  };
}
