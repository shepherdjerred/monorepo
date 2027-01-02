package com.shepherdjerred.thestorm.sndbots.domain.tactics;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Facing;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.team.Slot;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;
import com.shepherdjerred.thestorm.sndbots.domain.world.Option;
import com.shepherdjerred.thestorm.sndbots.domain.world.Stance;
import java.util.Map;
import java.util.Optional;

/**
 * How a bot that a human leads picks its fights: those that come to the human or to itself. It goes
 * after nobody, and a fight that takes it too far from the human is over. Whoever the human aims at
 * is the human's to fight, so as not to block the shot, unless they are upon the bot; then it
 * fights them from the side.
 */
final class Following {

  /** How far from its leader it may fight. */
  static final double LEASH = 7;

  /** An enemy this close to it is fought wherever it is. */
  static final double UPON = 3.5;

  /** What going back to a leader it has strayed from is worth: more than any fight. */
  private static final double RETURN = 1.5;

  /** How far to either side of a human's aim is in front of it, in degrees. */
  private static final double AIM = 30;

  /** How far beside an enemy it stands to strike it from the side. */
  private static final double FLANK = 2.7;

  /** A human who moves further than this in a tick is going somewhere. */
  private static final double STROLL = 0.05;

  private Following() {}

  /** The living human who leads the bot, if one does. */
  static Optional<CombatantView> leader(Situation situation) {
    return situation
        .slot()
        .filter(Slot::led)
        .flatMap(Slot::buddy)
        .flatMap(situation.snapshot()::combatant)
        .filter(CombatantView::alive);
  }

  /** How it stands in its place while there is nobody to fight: in a hurry if its leader moves. */
  static Stance stance(Situation situation) {
    var hurries =
        leader(situation).filter(human -> human.vel().horizontal().length() > STROLL).isPresent();
    if (hurries) return Stance.AGGRESSIVE;
    return situation.isLastAlive() ? Stance.STEALTH : Stance.CAUTIOUS;
  }

  /** Takes the fights it should not pick out of {@code scores}. */
  static void heed(Map<Option, Double> scores, Situation situation) {
    var leader = leader(situation);
    if (leader.isEmpty()) return;
    scores.put(Option.HUNT, 0.0);
    if (fights(situation, leader.orElseThrow())) return;
    scores.put(Option.ENGAGE, 0.0);
    if (away(situation, leader.orElseThrow()) > LEASH) scores.put(Option.TAKE_SLOT, RETURN);
  }

  /** Whether {@code option} is a fight a led bot should leave. */
  static boolean leaves(Option option, Situation situation) {
    return (option == Option.ENGAGE || option == Option.HUNT)
        && leader(situation).filter(human -> !fights(situation, human)).isPresent();
  }

  /** How it fights {@code enemy} from the side, if it has to and there is a way there. */
  static Optional<Planner.Engagement> aside(
      Situation situation, TacticsContext context, Situation.KnownEnemy enemy, String label) {
    if (context.keep().ranged() || !enemy.visible()) return Optional.empty();
    return flank(situation, enemy.pos())
        .map(
            to -> Planner.pathTo(situation, context, to, new Planner.Way(Stance.AGGRESSIVE, false)))
        .filter(route -> route.failure().isEmpty())
        .map(route ->
            new Planner.Engagement(
                Optional.of(enemy.id()),
                route,
                Stance.AGGRESSIVE,
                Optional.of(enemy.pos()),
                label + "-flank"));
  }

  /** Where to fight somebody at {@code enemy} from when it stands in front of its leader's aim. */
  static Optional<Vec3> flank(Situation situation, Vec3 enemy) {
    return leader(situation)
        .filter(human -> ahead(human, situation.self().pos()))
        .map(human -> {
          var aim = new Facing(human.yaw(), 0).direction();
          var right = new Vec3(-aim.z(), 0, aim.x());
          var side = situation.self().pos().minus(human.pos()).dot(right) < 0 ? -FLANK : FLANK;
          return enemy.plus(right.scale(side));
        });
  }

  private static boolean ahead(CombatantView leader, Vec3 at) {
    var away = at.minus(leader.pos()).horizontal();
    return !away.isZero() && Math.abs(new Facing(leader.yaw(), 0).yawDelta(Facing.of(away))) <= AIM;
  }

  /** Whether there is an enemy about that the bot should fight. */
  private static boolean fights(Situation situation, CombatantView leader) {
    var self = situation.self().pos();
    var near = away(situation, leader) <= LEASH;
    return situation.knownEnemies().stream()
        .anyMatch(enemy ->
            enemy.pos().distance(self) <= UPON
                || (near
                    && enemy.pos().distance(leader.pos()) <= LEASH
                    && !ahead(leader, enemy.pos())));
  }

  private static double away(Situation situation, CombatantView leader) {
    return situation.self().pos().distance(leader.pos());
  }
}
