package com.shepherdjerred.thestorm.sndbots.sim;

import com.shepherdjerred.thestorm.sndbots.app.BotProfile;
import com.shepherdjerred.thestorm.sndbots.domain.difficulty.LeverCurves;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.live.BlockWork;
import com.shepherdjerred.thestorm.sndbots.domain.personality.Archetype;
import com.shepherdjerred.thestorm.sndbots.domain.personality.Style;
import com.shepherdjerred.thestorm.sndbots.domain.team.Role;
import com.shepherdjerred.thestorm.sndbots.domain.world.BodyCommand;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.sndbots.domain.world.Kit;
import com.shepherdjerred.thestorm.sndbots.domain.world.TeamId;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.SplittableRandom;
import java.util.UUID;

/**
 * A body with no mind of its own, which does as it is told: to find out by hand whether ground can
 * be crossed. It moves, digs and builds as a {@link SimBattle}'s bots do.
 */
public final class Puppet {

  private static final double SKILL = 0.5;

  private final SimFighter body;
  private final SimMover mover;
  private final SimWork work;
  private long tick;

  public Puppet(Quarry ground, Vec3 at, SimBattle.Arms arms) {
    var profile =
        new BotProfile(
            new CombatantId(0),
            0,
            "puppet",
            new TeamId("puppets"),
            Kit.BERSERKER,
            LeverCurves.at(SKILL),
            new Style(SKILL, SKILL, SKILL, SKILL),
            Map.of(Role.ESCORT, 1.0),
            Archetype.TACTICIAN,
            Set.of(),
            Set.of());
    body = new SimFighter(new UUID(0, 0), "puppets", profile, 0);
    mover = new SimMover(ground.blocks());
    var combat =
        new SimCombat(ground.blocks(), List.of(body), new Sounds(), new SplittableRandom(0));
    work = new SimWork(ground, combat);
    body.live(at);
    body.arms = arms;
    work.begin(body);
  }

  /** Runs a tick in which it does {@code commands}: moving, jumping, breaking and placing. */
  public void tick(BodyCommand... commands) {
    tick++;
    work.look(List.of(body), tick);
    for (var command : commands) {
      switch (command) {
        case BodyCommand.MoveToward movement -> mover.move(body, movement, tick);
        case BodyCommand.Jump _ -> mover.jump(body, tick);
        case BodyCommand.Stop _ -> mover.stop(body);
        case BodyCommand.Break _, BodyCommand.Place _ -> {}
        default -> throw new IllegalArgumentException("a puppet cannot " + command);
      }
    }
    work.act(body, List.of(commands));
    mover.settle(body, tick);
  }

  public Vec3 at() {
    return body.body.pos;
  }

  public boolean stands() {
    return mover.stands(body.body);
  }

  public double seconds() {
    return tick / 20.0;
  }

  /** What it can dig and build now. */
  public BlockWork work() {
    return work.of(body.profile.id()).orElseThrow();
  }
}
