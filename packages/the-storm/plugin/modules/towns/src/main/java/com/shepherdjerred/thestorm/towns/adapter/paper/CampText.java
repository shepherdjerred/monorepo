package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.town.CampPolicy;
import com.shepherdjerred.thestorm.towns.domain.town.Town;

/** Player wording for a camp's protection, built from the policy rather than fixed numbers. */
final class CampText {

  private CampText() {}

  /** "1 day" or "{@code count} days". */
  static String days(long count) {
    return count(count, TownsCopy.campTextDay());
  }

  /** How long {@code camp} is kept after its last visit, such as "14 days". */
  static String kept(Town camp, CampPolicy policy) {
    return days(policy.tier(camp.activeDays()).days());
  }

  /**
   * What the next step would give {@code camp}, such as " After 2 more active days it rises to 30
   * days.", or empty at the top step. It starts with a space so it can follow a sentence.
   */
  static String next(Town camp, CampPolicy policy) {
    return policy
        .nextTier(camp.activeDays())
        .map(step ->
            TownsCopy.campTextNextTier(
                count(step.activeDays() - camp.activeDays(), TownsCopy.campTextMoreActiveDay()),
                days(step.days())))
        .orElse("");
  }

  private static String count(long count, String noun) {
    return count == 1
        ? TownsCopy.campTextPluralSingle(count, noun)
        : TownsCopy.campTextPluralMany(count, noun);
  }
}
