package com.shepherdjerred.thestorm.sndbots.sim;

import com.shepherdjerred.thestorm.sndbots.app.BotProfile;
import com.shepherdjerred.thestorm.sndbots.domain.difficulty.LeverCurves;
import com.shepherdjerred.thestorm.sndbots.domain.personality.Archetype;
import com.shepherdjerred.thestorm.sndbots.domain.personality.Style;
import com.shepherdjerred.thestorm.sndbots.domain.team.Role;
import com.shepherdjerred.thestorm.sndbots.domain.world.BodyCommand;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.sndbots.domain.world.Kit;
import com.shepherdjerred.thestorm.sndbots.domain.world.TeamId;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Those who play in a {@link SimBattle}: bodies with no mind of their own, which do as they are
 * told. They are fighters like any other, so both sides see them, hit them and kill them.
 */
public final class SimPlayers {

  private static final double SKILL = 0.5;

  private final Map<UUID, SimFighter> fighters;
  private final Map<UUID, List<BodyCommand>> told = new HashMap<>();

  /**
   * @param fighters everybody in the battle, whom players are added to
   */
  SimPlayers(Map<UUID, SimFighter> fighters) {
    this.fighters = fighters;
  }

  /** Adds a player without a body yet. */
  void join(UUID id, String side) {
    if (fighters.containsKey(id)) {
      throw new IllegalArgumentException(id + " has been in this battle before");
    }
    var number = fighters.size();
    var profile =
        new BotProfile(
            new CombatantId(number),
            number,
            "player",
            new TeamId(side),
            Kit.BERSERKER,
            LeverCurves.at(SKILL),
            new Style(SKILL, SKILL, SKILL, SKILL),
            Map.of(Role.ESCORT, 1.0),
            Archetype.TACTICIAN,
            Set.of(),
            Set.of());
    fighters.put(id, new SimFighter(id, side, profile, number));
    told.put(id, List.of());
  }

  /** Takes the body of a player away. */
  void leave(UUID id) {
    fighter(id).body.alive = false;
  }

  boolean has(UUID id) {
    return told.containsKey(id);
  }

  /** What the player {@code id} does in a tick. */
  List<BodyCommand> told(UUID id) {
    return told.getOrDefault(id, List.of());
  }

  /** Has the player {@code id} do {@code commands} every tick from now on. */
  public void tell(UUID id, List<BodyCommand> commands) {
    if (!has(id)) throw new IllegalArgumentException(id + " does not play in this battle");
    told.put(id, List.copyOf(commands));
  }

  /** Strikes {@code target}, if that is who the striker looks at. */
  public BodyCommand strike(UUID target) {
    return new BodyCommand.Attack(fighter(target).profile.id());
  }

  private SimFighter fighter(UUID id) {
    var fighter = fighters.get(id);
    if (fighter == null) throw new IllegalArgumentException("no " + id + " in this battle");
    return fighter;
  }
}
