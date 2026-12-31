/**
 * How long an answer is reused. The game server sends snapshots once a minute
 * and the browser already treats 30 seconds as fresh.
 */
export const ANSWER_LIFETIME_MS = 30_000;
/** Visitors write query strings, so the number of answers kept is bounded. */
export const ANSWER_LIMIT = 200;

/** Serialized successful answers, held in memory. The oldest leaves first. */
export function createAnswerCache(): {
  readonly get: (key: string, now: Date) => string | null;
  readonly set: (key: string, body: string, now: Date) => void;
} {
  const answers = new Map<string, { body: string; expiresAt: number }>();
  return {
    get: (key, now) => {
      const answer = answers.get(key);
      return answer !== undefined && now.getTime() < answer.expiresAt
        ? answer.body
        : null;
    },
    set: (key, body, now) => {
      // Deleting first moves a renewed answer to the back of the queue.
      answers.delete(key);
      const oldest = answers.keys().next();
      if (answers.size >= ANSWER_LIMIT && oldest.done !== true) {
        answers.delete(oldest.value);
      }
      answers.set(key, { body, expiresAt: now.getTime() + ANSWER_LIFETIME_MS });
    },
  };
}
