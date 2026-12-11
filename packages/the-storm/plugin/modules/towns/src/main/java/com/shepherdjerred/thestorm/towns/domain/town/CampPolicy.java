package com.shepherdjerred.thestorm.towns.domain.town;

import java.time.Duration;
import java.util.List;
import java.util.Optional;

/**
 * How camps behave, from {@code towns.yml}.
 *
 * @param chunks the most chunks one camp may hold
 * @param members the most people in a camp, including the owner
 * @param protection how long a camp lasts after its last member was seen, by how many days it has
 *     been active; the first step starts at zero active days and every later step keeps it longer
 * @param warnDays how long before it lapses a member who is online is warned
 * @param settleBlocks solid blocks placed in one chunk that count as starting a house
 * @param settleStayMinutes how long they must stay nearby before that block count counts
 */
public record CampPolicy(
    int chunks,
    int members,
    List<Protection> protection,
    int warnDays,
    int settleBlocks,
    int settleStayMinutes) {

  /**
   * One step of the protection table.
   *
   * @param activeDays the active days a camp needs for this step
   * @param days how long the camp then lasts after its last member was seen
   */
  public record Protection(int activeDays, int days) {

    public Protection {
      if (activeDays < 0) {
        throw new IllegalArgumentException("camp protection activeDays must not be negative");
      }
      if (days < 1) {
        throw new IllegalArgumentException("camp protection days must be at least 1");
      }
    }

    public Duration idle() {
      return Duration.ofDays(days);
    }
  }

  public CampPolicy {
    protection = List.copyOf(protection);
    if (chunks < 1 || chunks > 256) {
      throw new IllegalArgumentException("camp chunks must be 1..256: " + chunks);
    }
    if (members < 1 || members > 100) {
      throw new IllegalArgumentException("camp members must be 1..100: " + members);
    }
    if (protection.isEmpty() || protection.getFirst().activeDays() != 0) {
      throw new IllegalArgumentException("camp protection must start at activeDays 0");
    }
    for (var i = 1; i < protection.size(); i++) {
      var before = protection.get(i - 1);
      var step = protection.get(i);
      if (step.activeDays() <= before.activeDays() || step.days() <= before.days()) {
        throw new IllegalArgumentException(
            "camp protection activeDays and days must both rise at every step");
      }
    }
    if (warnDays < 0 || warnDays >= protection.getFirst().days()) {
      throw new IllegalArgumentException(
          "camp warnDays must be at least 0 and below the first protection days");
    }
    if (settleBlocks < 1) {
      throw new IllegalArgumentException("camp settleBlocks must be at least 1");
    }
    if (settleStayMinutes < 0) {
      throw new IllegalArgumentException("camp settleStayMinutes must not be negative");
    }
  }

  /** The step a camp active on {@code activeDays} days has reached. */
  public Protection tier(int activeDays) {
    var reached = protection.getFirst();
    for (var step : protection) {
      if (step.activeDays() <= activeDays) {
        reached = step;
      }
    }
    return reached;
  }

  /** The next step above the one {@code activeDays} has reached, or empty at the top. */
  public Optional<Protection> nextTier(int activeDays) {
    return protection.stream().filter(step -> step.activeDays() > activeDays).findFirst();
  }

  /** How long a camp active on {@code activeDays} days lasts after its last member was seen. */
  public Duration idleFor(int activeDays) {
    return tier(activeDays).idle();
  }

  public Duration warn() {
    return Duration.ofDays(warnDays);
  }

  public Duration settleStay() {
    return Duration.ofMinutes(settleStayMinutes);
  }
}
