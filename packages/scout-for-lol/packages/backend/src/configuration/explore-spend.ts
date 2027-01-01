export const DEFAULT_EXPLORE_SPEND_POLICY = {
  // One Ultrafast Sol call reserves a few dollars and then settles lower.
  // $10 lets a question make more than one call. $15 per person is several
  // of those. $40 shared stays well under the $200 monthly credit.
  globalMonthlyMicros: 40_000_000,
  userMonthlyMicros: 15_000_000,
  turnMicros: 10_000_000,
};

/**
 * People who share no server draw from their own pool, so none of them can
 * use up what server people have. $2 a person is about 20 ordinary questions
 * and $0.50 bounds the longest single one.
 */
export const DEFAULT_EXPLORE_SOLO_SPEND_POLICY = {
  globalMonthlyMicros: 10_000_000,
  userMonthlyMicros: 2_000_000,
  turnMicros: 500_000,
};

/**
 * The only model that answers people who share no server, whatever they or
 * their conversation ask for: a single call on the larger one reserves more
 * than their whole month.
 */
export const EXPLORE_SOLO_MODEL = "gpt-6-luna";
