package com.shepherdjerred.thestorm.sndbots.app;

import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;
import com.shepherdjerred.thestorm.sndbots.domain.perception.Perception;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.TacticsContext;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.Wayfinder;
import com.shepherdjerred.thestorm.sndbots.domain.team.SlotDealer;
import java.util.Optional;
import java.util.function.Supplier;

/**
 * How the teams of one match are led, where that is not a bomb match's own way.
 *
 * @param dealer positions the teams instead of the bomb playbook, if given
 * @param ways how bots get to where they are sent
 * @param ground the ground as it is now, where it changes and bots must see and fight on it so
 */
public record Doctrine(
    Optional<SlotDealer> dealer, Wayfinder ways, Optional<Supplier<BlockView>> ground) {

  /** The bomb playbook, on the map as it was baked. */
  public static final Doctrine BOMBS =
      new Doctrine(Optional.empty(), Wayfinder.AS_PLANNED, Optional.empty());

  /** How a bot that senses a baked map by {@code baked} does so this moment. */
  Perception senses(Perception baked) {
    return ground.map(now -> baked.over(now.get())).orElse(baked);
  }

  /** What a bot that plans on a baked map by {@code baked} plans by this moment. */
  TacticsContext plans(TacticsContext baked) {
    return ground.map(now -> baked.over(now.get())).orElse(baked);
  }
}
