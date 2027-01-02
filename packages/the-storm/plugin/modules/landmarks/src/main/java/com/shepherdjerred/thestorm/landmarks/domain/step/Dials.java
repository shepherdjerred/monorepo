package com.shepherdjerred.thestorm.landmarks.domain.step;

import com.shepherdjerred.thestorm.landmarks.domain.Checks;
import java.util.List;
import java.util.Set;

/**
 * Turn three rings until they match the sky. Guards come when the turns run out.
 *
 * @param reach how far the room reaches from the middle dial
 * @param spare how many more turns there are than the shortest way needs
 */
public record Dials(String id, Reach reach, int spare, Guards guards) implements Step {
  /** Where players stand to turn each ring, in order. */
  public static final List<String> DIALS = List.of("dial-1", "dial-2", "dial-3");

  /** The spot the room is measured from. */
  public static final String MIDDLE = "dial-2";

  public Dials {
    Checks.that(spare >= 0 && spare <= 30, "spare must be 0 to 30: " + spare);
  }

  @Override
  public Set<String> spots() {
    return Set.of(DIALS.get(0), DIALS.get(1), DIALS.get(2), Guards.SPOT);
  }
}
