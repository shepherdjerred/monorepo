package com.shepherdjerred.thestorm.sndbots.app;

import com.shepherdjerred.thestorm.sndbots.domain.tactics.Wayfinder;
import com.shepherdjerred.thestorm.sndbots.domain.team.SlotDealer;
import java.util.Optional;

/**
 * How the teams of one match are led, where that is not a bomb match's own way.
 *
 * @param dealer positions the teams instead of the bomb playbook, if given
 * @param ways how bots get to where they are sent
 */
public record Doctrine(Optional<SlotDealer> dealer, Wayfinder ways) {

  /** The bomb playbook, on the map as it was baked. */
  public static final Doctrine BOMBS = new Doctrine(Optional.empty(), Wayfinder.AS_PLANNED);
}
