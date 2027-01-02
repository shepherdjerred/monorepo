package com.shepherdjerred.thestorm.sndbots.app;

import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;
import com.shepherdjerred.thestorm.sndbots.domain.perception.Perception;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.TacticsContext;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.Wayfinder;
import com.shepherdjerred.thestorm.sndbots.domain.team.Blackboard;
import com.shepherdjerred.thestorm.sndbots.domain.team.SlotDealer;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.sndbots.domain.world.TeamId;
import java.util.Comparator;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.function.Supplier;
import java.util.function.ToLongFunction;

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

  /**
   * The tick a deal made for {@code team} at {@code tick} counts from. Dealing a side's positions
   * is the most work one tick can hold, so in a battle the sides take turns at it. Bomb matches
   * deal a period after the last deal, whenever that was.
   */
  long dealt(TeamId team, Set<TeamId> teams, long tick, int period) {
    if (dealer.isEmpty()) return tick;
    var before = teams.stream().filter(other -> other.value().compareTo(team.value()) < 0).count();
    return Cadence.aligned(tick, Math.toIntExact(before * period / teams.size()), period);
  }

  /**
   * Which of the teams that want a deal this cycle get it: in a battle only the one whose last deal
   * counts from longest ago, by {@code last}. Bots that have just joined the others wait too.
   */
  <T> List<T> turns(List<T> wanting, ToLongFunction<T> last) {
    if (dealer.isEmpty()) return wanting;
    return wanting.stream().min(Comparator.comparingLong(last)).stream().toList();
  }

  /** Whether {@code bot} has joined a battle and its side has not been dealt since. */
  boolean waits(Blackboard board, CombatantId bot) {
    return dealer.isPresent() && board.roleOf(bot).isEmpty();
  }

  /** How a bot that senses a baked map by {@code baked} does so this moment. */
  Perception senses(Perception baked) {
    return ground.map(now -> baked.over(now.get())).orElse(baked);
  }

  /** What a bot that plans on a baked map by {@code baked} plans by this moment. */
  TacticsContext plans(TacticsContext baked) {
    return ground.map(now -> baked.over(now.get())).orElse(baked);
  }
}
