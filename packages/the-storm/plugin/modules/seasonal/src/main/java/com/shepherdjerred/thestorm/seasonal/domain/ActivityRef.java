package com.shepherdjerred.thestorm.seasonal.domain;

/** One activity in one occurrence: the key every stored row carries. */
public record ActivityRef(String eventId, int year, String activityId) {

  public static ActivityRef of(Occurrence occurrence, Activity activity) {
    return new ActivityRef(occurrence.eventId(), occurrence.year(), activity.id());
  }

  /** Reward claim key for door {@code door} in {@code period}. */
  public String doorReward(int door, String period) {
    return "doors/" + activityId + "/" + door + "/" + period;
  }

  public String huntTierReward(HuntTier tier) {
    return "hunt/" + activityId + "/" + tier.finds();
  }

  public String goalTierReward(GoalTier tier) {
    return "goal/" + activityId + "/" + tier.at();
  }

  public String contestReward(int rank) {
    return "contest/" + activityId + "/" + rank;
  }
}
